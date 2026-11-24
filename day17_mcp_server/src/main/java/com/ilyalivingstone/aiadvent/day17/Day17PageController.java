package com.ilyalivingstone.aiadvent.day17;

import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;

@Controller
public class Day17PageController {
    @GetMapping({"/", "/day17", "/day17/"})
    public String page() {
        return "forward:/day17/index.html";
    }
}
