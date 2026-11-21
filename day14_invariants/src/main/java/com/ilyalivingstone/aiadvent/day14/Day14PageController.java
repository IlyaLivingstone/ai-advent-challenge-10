package com.ilyalivingstone.aiadvent.day14;

import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;

@Controller
public class Day14PageController {
    @GetMapping({"/", "/day14", "/day14/"})
    public String page() {
        return "forward:/day14/index.html";
    }
}
