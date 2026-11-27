package com.ilyalivingstone.aiadvent.day20;

import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;

@Controller
public class Day20PageController {
    @GetMapping({"/", "/day20", "/day20/"})
    public String page() {
        return "forward:/day20/index.html";
    }
}
