package com.ilyalivingstone.aiadvent.day23;

import com.ilyalivingstone.aiadvent.day23.cli.Args;
import com.ilyalivingstone.aiadvent.day23.cli.BatchCommand;
import com.ilyalivingstone.aiadvent.day23.cli.CliException;
import com.ilyalivingstone.aiadvent.day23.cli.Command;
import com.ilyalivingstone.aiadvent.day23.cli.ExitCodes;
import com.ilyalivingstone.aiadvent.day23.cli.SearchCommand;
import com.ilyalivingstone.aiadvent.day23.cli.ServeCommand;
import com.ilyalivingstone.aiadvent.day23.retrieval.RetrievalException;

import java.io.IOException;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Единая точка входа Day 23.
 *
 * <p>Команды: {@code serve} (постоянный loopback-сервис), {@code search}
 * (диагностика vector) и {@code batch} (матрица из JSON-файла). LLM и сеть
 * не вызываются ни одной командой.</p>
 */
public final class Day23Cli {

    private Day23Cli() {
    }

    public static void main(String[] args) {
        System.exit(run(args));
    }

    /** Выполняет CLI без {@link System#exit} — удобно для тестов. */
    public static int run(String[] args) {
        if (args == null || args.length == 0) {
            printUsage(System.err);
            return ExitCodes.ARGUMENTS;
        }
        String commandName = args[0];
        if ("help".equals(commandName) || "--help".equals(commandName) || "-h".equals(commandName)) {
            printUsage(System.out);
            return ExitCodes.SUCCESS;
        }
        Command command = commands().get(commandName);
        if (command == null) {
            System.err.println("error: неизвестная команда: " + commandName);
            printUsage(System.err);
            return ExitCodes.ARGUMENTS;
        }
        String[] rest = Arrays.copyOfRange(args, 1, args.length);
        try {
            Args parsed = Args.parse(rest, command.valueOptions(), command.flagOptions());
            if (parsed.has("help")) {
                System.out.println(command.usage());
                return ExitCodes.SUCCESS;
            }
            return command.run(parsed);
        } catch (CliException e) {
            System.err.println("error: " + e.getMessage());
            return e.exitCode();
        } catch (RetrievalException e) {
            System.err.println("error: " + e.getMessage());
            return ExitCodes.of(e.kind());
        } catch (IOException e) {
            System.err.println("error: " + e.getMessage());
            return ExitCodes.DATA;
        } catch (Exception e) {
            System.err.println("error: " + e.getClass().getSimpleName() + ": " + e.getMessage());
            return ExitCodes.INTERNAL;
        }
    }

    private static Map<String, Command> commands() {
        Map<String, Command> commands = new LinkedHashMap<>();
        commands.put("serve", new ServeCommand());
        commands.put("search", new SearchCommand());
        commands.put("batch", new BatchCommand());
        return commands;
    }

    private static void printUsage(java.io.PrintStream out) {
        out.println("Day 23 — реранкинг и фильтрация: retrieval-варианты и матрица.");
        out.println("Usage: day23 <command> [options]");
        out.println();
        out.println("Commands:");
        for (Map.Entry<String, Command> entry : commands().entrySet()) {
            out.println("  " + entry.getKey() + " — " + firstLine(entry.getValue().usage()));
        }
        out.println();
        out.println("Подробнее: day23 <command> --help");
        out.println("Пример: mvn -q exec:java -Dexec.args=\"serve --index s1 --index s2 --port 0 --token <hex>\"");
    }

    private static String firstLine(String text) {
        int newline = text.indexOf('\n');
        return newline < 0 ? text : text.substring(0, newline);
    }
}
