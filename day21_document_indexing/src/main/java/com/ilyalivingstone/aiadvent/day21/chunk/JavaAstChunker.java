package com.ilyalivingstone.aiadvent.day21.chunk;

import com.ilyalivingstone.aiadvent.day21.model.RawChunk;
import com.sun.source.tree.ClassTree;
import com.sun.source.tree.CompilationUnitTree;
import com.sun.source.tree.MethodTree;
import com.sun.source.tree.Tree;
import com.sun.source.tree.VariableTree;
import com.sun.source.util.JavacTask;
import com.sun.source.util.SourcePositions;
import com.sun.source.util.Trees;

import javax.tools.Diagnostic;
import javax.tools.DiagnosticCollector;
import javax.tools.JavaCompiler;
import javax.tools.JavaFileObject;
import javax.tools.StandardJavaFileManager;
import javax.tools.ToolProvider;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.stream.Collectors;

/**
 * AST-нарезка Java-файла: тип (класс/интерфейс/enum/record) становится
 * отдельным чанком-сводкой, каждый метод и конструктор — отдельным чанком с
 * точным диапазоном строк.
 *
 * <p>Перенесено из {@code ru.a3lab.sufler.indexer.code.JavaAstChunker}, но
 * парсер заменён на штатный JDK compiler API ({@code javax.tools} +
 * {@code com.sun.source}), чтобы проект не тянул внешний JavaParser.
 * Алгоритм чанкования, FQN, окна длинных методов и fallback для ошибок
 * разбора сохранены.</p>
 */
public final class JavaAstChunker {

    private final int maxLines;
    private final int maxChars;

    public JavaAstChunker(int maxLines, int maxChars) {
        this.maxLines = Math.max(20, maxLines);
        this.maxChars = Math.max(500, maxChars);
    }

    public List<RawChunk> chunk(Path file, String relPath) throws IOException {
        String source = Files.readString(file, StandardCharsets.UTF_8);
        List<String> lines = source.lines().toList();
        Parsed parsed = parse(file);
        if (!parsed.problems().isEmpty()) {
            return List.of(fileFallback(relPath, lines, "parse_error: "
                    + truncate(String.join("; ", parsed.problems()), 200)));
        }
        CompilationUnitTree unit = parsed.unit();
        if (unit.getTypeDecls().isEmpty()) {
            return List.of(fileFallback(relPath, lines, null));
        }
        String packageName = unit.getPackageName() == null ? "" : unit.getPackageName().toString();
        List<RawChunk> chunks = new ArrayList<>();
        for (Tree type : unit.getTypeDecls()) {
            if (type instanceof ClassTree classTree) {
                collectType(classTree, packageName, null, lines, source, unit, parsed.positions(), chunks);
            }
        }
        return chunks.isEmpty() ? List.of(fileFallback(relPath, lines, null)) : chunks;
    }

    private void collectType(ClassTree type, String packageName, String enclosingFqn,
                             List<String> lines, String source, CompilationUnitTree unit,
                             SourcePositions positions, List<RawChunk> out) {
        String simpleName = type.getSimpleName().toString();
        String fqn = enclosingFqn == null
                ? (packageName.isEmpty() ? simpleName : packageName + "." + simpleName)
                : enclosingFqn + "." + simpleName;
        String kind = kindOf(type);
        int typeStart = startLineWithJavadoc(lines, lineOf(unit, start(positions, unit, type)));
        int typeEnd = endLine(unit, source, positions, type, typeStart);

        out.add(new RawChunk(typeStart, typeEnd, kind, simpleName, fqn,
                kind + " " + simpleName, null,
                classSummary(type, lines, source, typeStart, typeEnd, unit, positions)));

        for (Tree member : type.getMembers()) {
            if (member instanceof MethodTree method) {
                boolean constructor = method.getReturnType() == null;
                addCallable(method, fqn, constructor ? "constructor" : "method",
                        lines, source, unit, positions, out);
            } else if (member instanceof ClassTree nested) {
                collectType(nested, packageName, fqn, lines, source, unit, positions, out);
            }
        }
    }

    private void addCallable(MethodTree node, String typeFqn, String kindLabel,
                             List<String> lines, String source, CompilationUnitTree unit,
                             SourcePositions positions, List<RawChunk> out) {
        String name = node.getName().toString();
        String params = node.getParameters().stream()
                .map(parameter -> parameter.getType().toString())
                .collect(Collectors.joining(", "));
        int start = startLineWithJavadoc(lines, lineOf(unit, start(positions, unit, node)));
        int end = endLine(unit, source, positions, node, start);
        String fqn = typeFqn + "#" + name + "(" + params + ")";
        String title = kindLabel + " " + name + "(" + params + ")";
        List<int[]> windows = splitWindows(start, end, maxLines, Math.min(15, maxLines / 10));
        if (windows.size() == 1) {
            out.add(new RawChunk(start, end, kindLabel, name, fqn, title, null,
                    sourceText(lines, start, end)));
            return;
        }
        int part = 1;
        for (int[] window : windows) {
            String partTitle = title + " [часть " + part + "/" + windows.size() + "]";
            out.add(new RawChunk(window[0], window[1], kindLabel, name, fqn, partTitle,
                    "split", sourceText(lines, window[0], window[1])));
            part++;
        }
    }

    private String classSummary(ClassTree type, List<String> lines, String source, int start, int end,
                                CompilationUnitTree unit, SourcePositions positions) {
        StringBuilder sb = new StringBuilder();
        int headerEnd = headerEndLine(type, lines, start, end, unit, positions);
        sb.append(sourceText(lines, start, headerEnd));
        List<String> members = new ArrayList<>();
        for (Tree member : type.getMembers()) {
            if (member instanceof VariableTree field) {
                int fieldStart = lineOf(unit, start(positions, unit, field));
                int fieldEnd = endLine(unit, source, positions, field, fieldStart);
                members.add(oneLine(sourceText(lines, fieldStart, fieldEnd)));
            } else if (member instanceof MethodTree method) {
                int methodStart = startLineWithJavadoc(lines, lineOf(unit, start(positions, unit, method)));
                int bodyStart = method.getBody() == null
                        ? endLine(unit, source, positions, method, methodStart) + 1
                        : lineOf(unit, start(positions, unit, method.getBody()));
                members.add(oneLine(signatureText(lines, methodStart, bodyStart)));
            } else if (member instanceof ClassTree nested) {
                members.add("nested " + kindOf(nested) + " " + nested.getSimpleName());
            }
        }
        if (kindOf(type).equals("enum")) {
            List<String> constants = enumConstants(lines, start, end);
            if (!constants.isEmpty()) {
                members.add("enum constants: " + String.join(", ", constants));
            }
        }
        for (String member : members) {
            String line = "  " + member;
            if (sb.length() + line.length() + 4 > maxChars) {
                sb.append("\n  … (сводка сокращена)");
                break;
            }
            sb.append('\n').append(line);
        }
        if (end > headerEnd) {
            sb.append("\n}");
        }
        return sb.toString();
    }

    private static List<int[]> splitWindows(int start, int end, int maxLines, int overlap) {
        List<int[]> windows = new ArrayList<>();
        if (end - start + 1 <= maxLines) {
            windows.add(new int[]{start, end});
            return windows;
        }
        int from = start;
        while (from <= end) {
            int to = Math.min(end, from + maxLines - 1);
            windows.add(new int[]{from, to});
            if (to >= end) {
                break;
            }
            from = to - overlap + 1;
        }
        return windows;
    }

    private static int headerEndLine(ClassTree type, List<String> lines, int start, int end,
                                     CompilationUnitTree unit, SourcePositions positions) {
        if (!type.getMembers().isEmpty()) {
            int firstMemberStart = startLineWithJavadoc(lines,
                    lineOf(unit, start(positions, unit, type.getMembers().get(0))));
            return Math.max(start, firstMemberStart - 1);
        }
        return end;
    }

    private static int start(SourcePositions positions, CompilationUnitTree unit, Tree node) {
        long position = positions.getStartPosition(unit, node);
        return position < 0 ? 0 : (int) position;
    }

    private static int lineOf(CompilationUnitTree unit, int position) {
        if (position <= 0) {
            return 1;
        }
        return (int) unit.getLineMap().getLineNumber(position);
    }

    private static int endLine(CompilationUnitTree unit, String source, SourcePositions positions,
                               Tree node, int fallback) {
        long position = positions.getEndPosition(unit, node);
        if (position < 0) {
            return fallback;
        }
        int end = (int) Math.min(position, source.length());
        if (end > 0 && source.charAt(end - 1) == '\n') {
            end--;
        }
        return Math.max(fallback, lineOf(unit, end));
    }

    private static int startLineWithJavadoc(List<String> lines, int startLine) {
        int index = startLine - 2;
        while (index >= 0 && (lines.get(index).isBlank() || lines.get(index).trim().startsWith("@"))) {
            index--;
        }
        if (index < 0 || !lines.get(index).trim().endsWith("*/")) {
            return startLine;
        }
        for (int i = index; i >= 0; i--) {
            String trimmed = lines.get(i).trim();
            if (trimmed.startsWith("/**")) {
                return i + 1;
            }
            if (trimmed.startsWith("/*") && !trimmed.startsWith("/**")) {
                break;
            }
            if (i < index && !trimmed.startsWith("*") && !trimmed.isEmpty()) {
                break;
            }
        }
        return startLine;
    }

    private static String sourceText(List<String> lines, int startLine, int endLine) {
        int from = Math.max(1, startLine);
        int to = Math.min(lines.size(), endLine);
        if (from > to || lines.isEmpty()) {
            return "";
        }
        return String.join("\n", lines.subList(from - 1, to));
    }

    private static String signatureText(List<String> lines, int start, int bodyStart) {
        int end = Math.max(start, bodyStart - 1);
        return sourceText(lines, start, end);
    }

    private static List<String> enumConstants(List<String> lines, int start, int end) {
        List<String> constants = new ArrayList<>();
        boolean inBody = false;
        int lastLine = Math.min(end, lines.size());
        for (int i = start; i <= lastLine; i++) {
            String line = lines.get(i - 1);
            if (!inBody) {
                int brace = line.indexOf('{');
                if (brace < 0) {
                    continue;
                }
                line = line.substring(brace + 1);
                inBody = true;
            }
            String trimmed = line.trim();
            if (trimmed.startsWith(";") || trimmed.startsWith("}")) {
                break;
            }
            if (trimmed.isEmpty() || trimmed.startsWith("//") || trimmed.startsWith("/*")
                    || trimmed.startsWith("*")) {
                continue;
            }
            String withoutComment = trimmed.replaceAll("/\\*.*?\\*/", "");
            for (String part : withoutComment.split(",")) {
                String candidate = part.trim().replaceAll("[;{}]", "");
                if (candidate.matches("[A-Za-z_$][A-Za-z0-9_$]*")) {
                    constants.add(candidate);
                }
            }
            if (trimmed.contains(";")) {
                break;
            }
        }
        return constants;
    }

    private RawChunk fileFallback(String relPath, List<String> lines, String note) {
        int end = Math.max(1, Math.min(lines.size(), 400));
        String text = lines.isEmpty() ? "" : String.join("\n", lines.subList(0, end));
        if (text.length() > maxChars) {
            text = text.substring(0, maxChars) + "\n… (файл сокращён)";
        }
        return new RawChunk(1, Math.max(1, lines.size()), "file",
                relPath, null, "file " + relPath, note, text);
    }

    private static String oneLine(String text) {
        return text.replaceAll("\\s+", " ").trim();
    }

    private static String truncate(String text, int max) {
        if (text == null) {
            return "";
        }
        return text.length() <= max ? text : text.substring(0, max) + "…";
    }

    private static String kindOf(ClassTree type) {
        return switch (type.getKind()) {
            case INTERFACE -> "interface";
            case ENUM -> "enum";
            case RECORD -> "record";
            case ANNOTATION_TYPE -> "annotation";
            default -> "class";
        };
    }

    private Parsed parse(Path file) {
        JavaCompiler compiler = ToolProvider.getSystemJavaCompiler();
        if (compiler == null) {
            return Parsed.failed("no system Java compiler");
        }
        DiagnosticCollector<JavaFileObject> diagnostics = new DiagnosticCollector<>();
        try (StandardJavaFileManager fileManager = compiler.getStandardFileManager(diagnostics, null,
                StandardCharsets.UTF_8)) {
            Iterable<? extends JavaFileObject> units = fileManager.getJavaFileObjects(file.toFile());
            JavacTask task = (JavacTask) compiler.getTask(null, fileManager, diagnostics,
                    List.of("-proc:none"), null, units);
            var iterator = task.parse().iterator();
            List<String> problems = new ArrayList<>();
            for (Diagnostic<? extends JavaFileObject> diagnostic : diagnostics.getDiagnostics()) {
                if (diagnostic.getKind() == Diagnostic.Kind.ERROR) {
                    problems.add("line " + diagnostic.getLineNumber() + ": "
                            + diagnostic.getMessage(Locale.ROOT));
                }
            }
            if (!problems.isEmpty()) {
                return Parsed.failed(String.join("; ", problems));
            }
            if (!iterator.hasNext()) {
                return Parsed.failed("no compilation unit");
            }
            CompilationUnitTree unit = iterator.next();
            SourcePositions positions = Trees.instance(task).getSourcePositions();
            return new Parsed(unit, positions, List.of());
        } catch (IOException e) {
            return Parsed.failed(e.getMessage());
        } catch (RuntimeException e) {
            return Parsed.failed(e.getClass().getSimpleName() + ": " + e.getMessage());
        }
    }

    private record Parsed(CompilationUnitTree unit, SourcePositions positions, List<String> problems) {

        static Parsed failed(String problem) {
            return new Parsed(null, null, List.of(problem == null ? "parse failure" : problem));
        }
    }
}
