package com.ilyalivingstone.aiadvent.day15;

import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;

@Controller
public class Day15PageController {
    @GetMapping({"/", "/day15", "/day15/"})
    public String page() {
        return "forward:/day15/index.html";
    }
}
