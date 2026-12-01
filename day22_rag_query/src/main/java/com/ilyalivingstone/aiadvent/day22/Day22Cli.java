package com.ilyalivingstone.aiadvent.day22;

import com.ilyalivingstone.aiadvent.day22.cli.Args;
import com.ilyalivingstone.aiadvent.day22.cli.AskCommand;
import com.ilyalivingstone.aiadvent.day22.cli.CliException;
import com.ilyalivingstone.aiadvent.day22.cli.Command;
import com.ilyalivingstone.aiadvent.day22.cli.EvalCommand;
import com.ilyalivingstone.aiadvent.day22.cli.ExitCodes;
import com.ilyalivingstone.aiadvent.day22.cli.ReportCommand;
import com.ilyalivingstone.aiadvent.day22.cli.SearchCommand;
import com.ilyalivingstone.aiadvent.day22.cli.ValidateQuestionsCommand;
import com.ilyalivingstone.aiadvent.day22.retrieval.RetrievalException;

import java.io.IOException;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Единая точка входа Day 22.
 *
 * <p>Роутинг: {@code day22 <command> [options]}. Команды регистрируются в
 * {@link #commands()}; каждая сама объявляет свои value-опции и флаги. Слой
 * retrieval подключён в t2 ({@code search}); {@code ask}/{@code eval}/
 * {@code report}/{@code validate-questions} добавляются в t3/t4 одной строкой
 * регистрации, без переписывания dispatch.</p>
 */
public final class Day22Cli {

    private Day22Cli() {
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

    /** Реестр команд. t3/t4 добавляют сюда по одной строке. */
    private static Map<String, Command> commands() {
        Map<String, Command> commands = new LinkedHashMap<>();
        commands.put("search", new SearchCommand());
        commands.put("ask", new AskCommand());
        commands.put("eval", new EvalCommand());
        commands.put("report", new ReportCommand());
        commands.put("validate-questions", new ValidateQuestionsCommand());
        return commands;
    }

    private static void printUsage(java.io.PrintStream out) {
        out.println("Day 22 — первый RAG-запрос: retrieval → prompt → LLM (rag | no-rag).");
        out.println("Usage: day22 <command> [options]");
        out.println();
        out.println("Commands:");
        for (Map.Entry<String, Command> entry : commands().entrySet()) {
            out.println("  " + entry.getKey() + " — " + firstLine(entry.getValue().usage()));
        }
        out.println();
        out.println("Подробнее: day22 <command> --help");
        out.println("Пример: mvn -q exec:java -Dexec.args=\"search --index s1 --query '...' --top-k 5\"");
    }

    private static String firstLine(String text) {
        int newline = text.indexOf('\n');
        return newline < 0 ? text : text.substring(0, newline);
    }
}
