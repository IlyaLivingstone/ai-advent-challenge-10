package com.ilyalivingstone.aiadvent.day19;

import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;

@Controller
public class Day19PageController {
    @GetMapping({"/", "/day19", "/day19/"})
    public String page() {
        return "forward:/day19/index.html";
    }
}
