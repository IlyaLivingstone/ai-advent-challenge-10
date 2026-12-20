package brain.server;

import brain.api.Note;
import brain.api.Problem;

final class ApiFailure extends RuntimeException {
    final int status;
    final Problem problem;

    private ApiFailure(int status, String code, String message, Note current) {
        super(code);
        this.status = status;
        this.problem = new Problem(code, message, current);
    }

    static ApiFailure invalid() { return new ApiFailure(400, "invalid_request", "Проверьте параметры запроса", null); }
    static ApiFailure unauthorized() { return new ApiFailure(401, "unauthorized", "Войдите в аккаунт", null); }
    static ApiFailure forbidden() { return new ApiFailure(403, "forbidden", "Действие недоступно", null); }
    static ApiFailure missing() { return new ApiFailure(404, "not_found", "Запись не найдена", null); }
    static ApiFailure conflict(Note current) { return new ApiFailure(409, "conflict", "Данные уже изменились", current); }
    static ApiFailure unavailable() { return new ApiFailure(503, "unavailable", "Сервис временно недоступен", null); }
}
