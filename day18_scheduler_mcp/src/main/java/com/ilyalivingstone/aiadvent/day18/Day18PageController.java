package com.ilyalivingstone.aiadvent.day18;

import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;

@Controller
public class Day18PageController {
    @GetMapping({"/", "/day18", "/day18/"})
    public String page() {
        return "forward:/day18/index.html";
    }
}
