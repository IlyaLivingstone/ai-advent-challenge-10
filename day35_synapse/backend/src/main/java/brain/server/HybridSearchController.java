package brain.server;

import brain.HybridSearch;
import java.util.List;
import java.util.Set;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

@RestController
class HybridSearchController {
    private final ObjectProvider<HybridSearch> search;

    HybridSearchController(ObjectProvider<HybridSearch> search) { this.search = search; }

    @PostMapping("/api/v1/search/hybrid")
    List<HybridSearch.Match> search(@RequestBody HybridSearch.Query body) {
        if (body.query() == null || body.query().isBlank() || !NoteValidation.storable(body.query(), 1000)
                || body.today() == null || body.today().getYear() < 1 || body.today().getYear() > 9999
                || body.filter() == null || !("tasks".equals(body.scope()) && Set.of("active","done","today","late").contains(body.filter())
                || "notes".equals(body.scope()) && Set.of("all","favorite","archived").contains(body.filter()))) {
            throw ApiFailure.invalid();
        }
        var service = search.getIfAvailable();
        if (service == null) throw ApiFailure.unavailable();
        return service.search(ApiSecurity.owner(), body);
    }
}
