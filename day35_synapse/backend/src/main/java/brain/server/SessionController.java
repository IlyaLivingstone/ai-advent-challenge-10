package brain.server;

import brain.api.*;
import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.time.Duration;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
import org.springframework.web.bind.annotation.RestController;

@RestController
class SessionController implements AuthApi {
    private static final String COOKIE = "day35_brain_refresh";
    private final Sessions sessions;
    private final HttpServletRequest request;
    private final HttpServletResponse response;
    private final String version;

    SessionController(Sessions sessions, HttpServletRequest request, HttpServletResponse response,
                      @Value("${brain.version}") String version) {
        this.sessions = sessions;
        this.request = request;
        this.response = response;
        this.version = version;
    }

    @Override public Session register(String client, Register body) {
        checkClient(client);
        return session(client, sessions.register(body.email(), body.password(), body.invite(), client));
    }

    @Override public Session login(String client, Login body) {
        checkClient(client);
        return session(client, sessions.login(body.email(), body.password(), client));
    }

    @Override public Session refresh(String client, Refresh body) {
        checkClient(client);
        return session(client, sessions.refresh(refreshToken(client, body), client));
    }

    @Override public Info logout(String client, Refresh body) {
        checkClient(client);
        sessions.logout(refreshToken(client, body), client);
        if (client.equals("web")) cookie("", Duration.ZERO);
        return new Info("UP", version);
    }

    private void checkClient(String client) {
        if (!client.equals("web") && !client.equals("android")) throw ApiFailure.invalid();
        // Browser subresource requests cannot cross origins with X-Client (no CORS).
        // Reject cross-site Fetch Metadata as a second check, including navigations.
        if ("cross-site".equals(request.getHeader("Sec-Fetch-Site"))) throw ApiFailure.forbidden();
    }

    private String refreshToken(String client, Refresh body) {
        if (client.equals("android")) return body.refreshToken();
        if (body.refreshToken() != null) throw ApiFailure.invalid();
        if (request.getCookies() != null) {
            for (Cookie cookie : request.getCookies()) {
                if (COOKIE.equals(cookie.getName())) return cookie.getValue();
            }
        }
        return null;
    }

    private Session session(String client, Sessions.Issued token) {
        boolean web = client.equals("web");
        if (web) cookie(token.refresh(), Duration.ofDays(30));
        return new Session(token.owner(), token.email(), token.access(), web ? null : token.refresh());
    }

    private void cookie(String value, Duration maxAge) {
        response.addHeader(HttpHeaders.SET_COOKIE, ResponseCookie.from(COOKIE, value)
                .path("/api/v1/auth").maxAge(maxAge).httpOnly(true).secure(request.isSecure())
                .sameSite("Strict").build().toString());
    }
}
