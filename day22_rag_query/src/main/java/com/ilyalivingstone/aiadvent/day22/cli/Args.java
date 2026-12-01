package com.ilyalivingstone.aiadvent.day22.cli;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Минимальный разбор аргументов без внешних библиотек.
 * Поддерживает {@code --name value}, {@code --name=value} и флаги.
 */
public final class Args {

    private final Map<String, String> values = new LinkedHashMap<>();
    private final Set<String> flags = new java.util.LinkedHashSet<>();
    private final List<String> positional = new ArrayList<>();

    private Args() {
    }

    public static Args parse(String[] args, Set<String> valueOptions, Set<String> flagOptions) {
        Args parsed = new Args();
        for (int i = 0; i < args.length; i++) {
            String arg = args[i];
            if (arg.equals("--help") || arg.equals("-h")) {
                parsed.flags.add("help");
                continue;
            }
            if (!arg.startsWith("--")) {
                parsed.positional.add(arg);
                continue;
            }
            String name = arg.substring(2);
            String inline = null;
            int equals = name.indexOf('=');
            if (equals >= 0) {
                inline = name.substring(equals + 1);
                name = name.substring(0, equals);
            }
            if (flagOptions.contains(name)) {
                if (inline != null) {
                    throw new CliException(2, "flag --" + name + " does not take a value");
                }
                parsed.flags.add(name);
            } else if (valueOptions.contains(name)) {
                String value = inline;
                if (value == null) {
                    if (i + 1 >= args.length) {
                        throw new CliException(2, "option --" + name + " expects a value");
                    }
                    value = args[++i];
                }
                parsed.values.put(name, value);
            } else {
                throw new CliException(2, "unknown argument: " + arg);
            }
        }
        return parsed;
    }

    public boolean has(String name) {
        return flags.contains(name);
    }

    public String get(String name) {
        return values.get(name);
    }

    public String get(String name, String defaultValue) {
        return values.getOrDefault(name, defaultValue);
    }

    public String require(String name) {
        String value = values.get(name);
        if (value == null || value.isBlank()) {
            throw new CliException(2, "missing required option --" + name);
        }
        return value;
    }

    public Path path(String name) {
        return Path.of(require(name));
    }

    public Path path(String name, Path defaultValue) {
        String value = values.get(name);
        return value == null ? defaultValue : Path.of(value);
    }

    public int integer(String name, int defaultValue) {
        String value = values.get(name);
        if (value == null) {
            return defaultValue;
        }
        try {
            return Integer.parseInt(value);
        } catch (NumberFormatException e) {
            throw new CliException(2, "option --" + name + " must be an integer: " + value);
        }
    }

    public List<String> positional() {
        return List.copyOf(positional);
    }
}
