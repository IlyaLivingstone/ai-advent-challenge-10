package brain.server;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.List;
import java.util.UUID;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.AnonymousAuthenticationFilter;
import org.springframework.web.filter.OncePerRequestFilter;
import static jakarta.servlet.DispatcherType.ASYNC;
import static jakarta.servlet.DispatcherType.ERROR;

@Configuration
class ApiSecurity {
    private static final String[] INFO = {"/api/v1/health", "/api/v1/version"};
    private static final String[] AUTH = {"/api/v1/auth/register", "/api/v1/auth/login", "/api/v1/auth/refresh", "/api/v1/auth/logout"};

    @Bean SecurityFilterChain apiFilterChain(HttpSecurity http, Sessions sessions, ObjectMapper json) throws Exception {
        return http.csrf(AbstractHttpConfigurer::disable)
                .formLogin(AbstractHttpConfigurer::disable).httpBasic(AbstractHttpConfigurer::disable)
                .logout(AbstractHttpConfigurer::disable).requestCache(AbstractHttpConfigurer::disable)
                .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .exceptionHandling(e -> e.authenticationEntryPoint((req, res, ex) -> {
                    res.setHeader(HttpHeaders.WWW_AUTHENTICATE, "Bearer");
                    write(res, json, ApiFailure.unauthorized());
                }).accessDeniedHandler((req, res, ex) -> write(res, json, ApiFailure.forbidden())))
                .authorizeHttpRequests(a -> a.dispatcherTypeMatchers(ASYNC, ERROR).permitAll()
                        .requestMatchers(HttpMethod.GET, INFO).permitAll()
                        .requestMatchers(HttpMethod.POST, AUTH).permitAll()
                        .anyRequest().authenticated())
                .addFilterBefore(new OncePerRequestFilter() {
                    @Override protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response,
                                                             FilterChain chain) throws IOException, ServletException {
                        response.setHeader(HttpHeaders.CACHE_CONTROL, "no-store");
                        String header = request.getHeader(HttpHeaders.AUTHORIZATION);
                        if (header != null && header.regionMatches(true, 0, "Bearer ", 0, 7)) {
                            UUID owner;
                            try { owner = sessions.authenticate(header.substring(7)); }
                            catch (DataAccessException ex) { write(response, json, ApiFailure.unavailable()); return; }
                            if (owner != null) {
                                var context = SecurityContextHolder.createEmptyContext();
                                context.setAuthentication(UsernamePasswordAuthenticationToken.authenticated(owner, null, List.of()));
                                SecurityContextHolder.setContext(context);
                            }
                        }
                        chain.doFilter(request, response);
                    }
                }, AnonymousAuthenticationFilter.class).build();
    }

    static UUID owner() {
        var auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth != null && auth.getPrincipal() instanceof UUID id) return id;
        throw ApiFailure.unauthorized();
    }

    private static void write(HttpServletResponse response, ObjectMapper json, ApiFailure ex) throws IOException {
        response.setStatus(ex.status);
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        json.writeValue(response.getOutputStream(), ex.problem);
    }
}
