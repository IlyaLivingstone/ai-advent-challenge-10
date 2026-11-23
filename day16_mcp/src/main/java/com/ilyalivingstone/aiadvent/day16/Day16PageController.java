package com.ilyalivingstone.aiadvent.day16;

import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;

@Controller
public class Day16PageController {
    @GetMapping({"/", "/day16", "/day16/"})
    public String page() {
        return "forward:/day16/index.html";
    }
}
