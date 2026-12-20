package brain.server;

import java.security.MessageDigest;
import java.util.Locale;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
class Sessions {
    record User(UUID id, String email, String passwordHash) {}
    record Issued(UUID owner, String email, String access, String refresh) {}

    private final JdbcTemplate db;
    private final BCryptPasswordEncoder passwords = new BCryptPasswordEncoder(12);
    private final String dummy = passwords.encode(Credentials.passwordInput(Credentials.token()));
    private final String invite;

    Sessions(JdbcTemplate db, @Value("${brain.invite}") String invite) {
        this.db = db;
        this.invite = invite;
    }

    @Transactional
    public Issued register(String email, String password, String suppliedInvite, String client) {
        email = email(email);
        checkPassword(password, true);
        if (invite.isBlank() || suppliedInvite.length() > 4096
                || !MessageDigest.isEqual(Credentials.hash(invite), Credentials.hash(suppliedInvite))) {
            throw ApiFailure.forbidden();
        }
        var user = new User(UUID.randomUUID(), email, passwords.encode(Credentials.passwordInput(password)));
        int inserted = db.update("INSERT INTO brain_users(id,email,password_hash) VALUES(?,?,?) ON CONFLICT(email) DO NOTHING",
                user.id, user.email, user.passwordHash);
        if (inserted == 0) throw ApiFailure.conflict(null);
        return issue(user, client);
    }

    @Transactional
    public Issued login(String email, String password, String client) {
        var normalized = email(email);
        checkPassword(password, false);
        var user = db.query("SELECT id,email,password_hash FROM brain_users WHERE email=?",
                (rs, i) -> new User(rs.getObject(1, UUID.class), rs.getString(2), rs.getString(3)), normalized)
                .stream().findFirst().orElse(null);
        if (!passwords.matches(Credentials.passwordInput(password), user == null ? dummy : user.passwordHash)
                || user == null) throw ApiFailure.unauthorized();
        return issue(user, client);
    }

    @Transactional
    public Issued refresh(String old, String client) {
        if (!Credentials.tokenShape(old)) throw ApiFailure.unauthorized();
        var access = Credentials.token();
        var refresh = Credentials.token();
        return db.query("""
                UPDATE brain_sessions s SET refresh_hash=?, access_hash=?,
                    access_until=now()+interval '15 minutes', refresh_until=now()+interval '30 days'
                FROM brain_users u WHERE s.owner_id=u.id AND s.refresh_hash=? AND s.client=? AND s.refresh_until>now()
                RETURNING u.id,u.email
                """, (rs, i) -> new Issued(rs.getObject(1, UUID.class), rs.getString(2), access, refresh),
                Credentials.hash(refresh), Credentials.hash(access), Credentials.hash(old), client)
                .stream().findFirst().orElseThrow(ApiFailure::unauthorized);
    }

    public void logout(String token, String client) {
        if (Credentials.tokenShape(token)) {
            db.update("DELETE FROM brain_sessions WHERE refresh_hash=? AND client=?", Credentials.hash(token), client);
        }
    }

    UUID authenticate(String token) {
        if (!Credentials.tokenShape(token)) return null;
        return db.query("SELECT owner_id FROM brain_sessions WHERE access_hash=? AND access_until>now()",
                (rs, i) -> rs.getObject(1, UUID.class), Credentials.hash(token)).stream().findFirst().orElse(null);
    }

    private Issued issue(User user, String client) {
        var access = Credentials.token();
        var refresh = Credentials.token();
        db.update("""
                INSERT INTO brain_sessions(refresh_hash,access_hash,owner_id,client,access_until,refresh_until)
                VALUES(?,?,?,?,now()+interval '15 minutes',now()+interval '30 days')
                """, Credentials.hash(refresh), Credentials.hash(access), user.id, client);
        return new Issued(user.id, user.email, access, refresh);
    }

    private static String email(String input) {
        String email = input.strip().toLowerCase(Locale.ROOT);
        if (email.length() > 254 || !email.matches("[^\\s@]+@[^\\s@]+\\.[^\\s@]+") || email.indexOf(0) >= 0) {
            throw ApiFailure.invalid();
        }
        return email;
    }

    private static void checkPassword(String password, boolean register) {
        if (password.length() > 4096 || (register && password.codePointCount(0, password.length()) < 8)) {
            throw ApiFailure.invalid();
        }
    }
}
