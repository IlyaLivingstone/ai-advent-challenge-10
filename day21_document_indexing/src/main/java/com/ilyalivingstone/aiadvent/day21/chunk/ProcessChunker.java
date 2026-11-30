package com.ilyalivingstone.aiadvent.day21.chunk;

import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NamedNodeMap;
import org.w3c.dom.Node;
import org.w3c.dom.NodeList;
import com.ilyalivingstone.aiadvent.day21.model.RawChunk;

import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilder;
import javax.xml.parsers.DocumentBuilderFactory;
import org.xml.sax.SAXException;
import org.xml.sax.SAXParseException;
import org.xml.sax.helpers.DefaultHandler;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Компактная текстовая сводка BPMN-процесса вместо полного XML.
 *
 * <p>XML с координатами BPMN-диаграммы (сотни строк {@code bpmndi:*}) для
 * поиска бесполезен: вопрос «в каком порядке идут шаги» решает не разметка, а
 * граф. Поэтому из файла извлекаются только смысловые элементы: id/name
 * процесса, serviceTask с {@code delegateExpression}, шлюзы с условиями,
 * переходы {@code sequenceFlow source→target}, основной путь от start к end и
 * fail-ветки. Ссылка {@code path:lines} указывает на элемент {@code <process>}.</p>
 *
 * <p>Сводка детерминирована: элементы обходятся в порядке документа, поэтому
 * одинаковый BPMN даёт одинаковый текст и id чанка.</p>
 */
public final class ProcessChunker {

    private static final Set<String> FLOW_NODE_TYPES = Set.of(
            "startEvent", "endEvent", "serviceTask", "userTask", "task", "scriptTask",
            "sendTask", "receiveTask", "manualTask", "businessRuleTask", "callActivity",
            "subProcess", "exclusiveGateway", "parallelGateway", "inclusiveGateway",
            "eventBasedGateway", "intermediateCatchEvent", "intermediateThrowEvent",
            "boundaryEvent", "complexGateway");

    private static final Set<String> GATEWAY_TYPES = Set.of(
            "exclusiveGateway", "parallelGateway", "inclusiveGateway", "eventBasedGateway",
            "complexGateway");

    private static final Pattern TITLE_TAG = Pattern.compile("<[^>]*>");

    private final int maxChars;

    public ProcessChunker(int maxChars) {
        this.maxChars = Math.max(2000, maxChars);
    }

    public List<RawChunk> chunk(String fileName, String content) {
        List<String> lines = content.lines().toList();
        String stem = stripExtension(fileName);
        try {
            Document document = parse(content);
            List<Element> processes = elements(document.getDocumentElement(), "process");
            if (processes.isEmpty()) {
                return List.of(fallback(stem, lines, "в XML нет элемента process"));
            }
            List<RawChunk> chunks = new ArrayList<>();
            for (Element process : processes) {
                String id = attr(process, "id");
                String processId = id == null || id.isBlank() ? stem : id;
                int[] range = processRange(lines, processId);
                String summary = summarize(process, processId, stem);
                chunks.add(new RawChunk(range[0], range[1], "process", processId, null,
                        "BPMN " + processId + " — порядок этапов", "process-summary",
                        truncate(summary, maxChars)));
            }
            return chunks;
        } catch (Exception e) {
            return List.of(fallback(stem, lines, e.getMessage()));
        }
    }

    private static RawChunk fallback(String stem, List<String> lines, String reason) {
        int end = Math.max(1, lines.size());
        String message = reason == null || reason.isBlank() ? "не удалось разобрать XML" : reason;
        String text = "BPMN " + stem + " — сводка недоступна: " + message;
        return new RawChunk(1, end, "process", stem, null, "BPMN " + stem, "parse_error: " + message, text);
    }

    private static Document parse(String content) throws Exception {
        DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
        factory.setNamespaceAware(true);
        factory.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
        factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
        factory.setFeature("http://xml.org/sax/features/external-general-entities", false);
        factory.setFeature("http://xml.org/sax/features/external-parameter-entities", false);
        factory.setXIncludeAware(false);
        factory.setExpandEntityReferences(false);
        DocumentBuilder builder = factory.newDocumentBuilder();
        builder.setErrorHandler(new DefaultHandler() {
            @Override
            public void error(SAXParseException exception) throws SAXException {
                throw exception;
            }

            @Override
            public void fatalError(SAXParseException exception) throws SAXException {
                throw exception;
            }
        });
        return builder.parse(new ByteArrayInputStream(content.getBytes(StandardCharsets.UTF_8)));
    }

    /** Прямые и вложенные потомки с нужным локальным именем — в порядке документа. */
    private static List<Element> elements(Element root, String localName) {
        List<Element> result = new ArrayList<>();
        NodeList nodes = root.getElementsByTagNameNS("*", localName);
        for (int i = 0; i < nodes.getLength(); i++) {
            result.add((Element) nodes.item(i));
        }
        return result;
    }

    private static String summarize(Element process, String processId, String fileName) {
        String name = attr(process, "name");
        String executable = attr(process, "isExecutable");
        Map<String, String> nodes = new LinkedHashMap<>();
        Map<String, String> nodeTypes = new LinkedHashMap<>();
        Map<String, String> delegates = new LinkedHashMap<>();
        List<String[]> flows = new ArrayList<>();
        List<String> failNodes = new ArrayList<>();
        List<String> endEvents = new ArrayList<>();
        List<String> startEvents = new ArrayList<>();

        NodeList all = process.getElementsByTagNameNS("*", "*");
        for (int i = 0; i < all.getLength(); i++) {
            Node node = all.item(i);
            if (node.getNodeType() != Node.ELEMENT_NODE) {
                continue;
            }
            Element element = (Element) node;
            String type = localName(element);
            String id = attr(element, "id");
            if (id == null || id.isBlank()) {
                continue;
            }
            if ("sequenceFlow".equals(type)) {
                String source = attr(element, "sourceRef");
                String target = attr(element, "targetRef");
                if (source != null && target != null) {
                    flows.add(new String[]{source, target, condition(element), id});
                }
            } else if (FLOW_NODE_TYPES.contains(type)) {
                String label = attr(element, "name");
                String delegate = delegateExpression(element);
                String display = display(label, id);
                nodes.put(id, display);
                nodeTypes.put(id, type);
                if (delegate != null) {
                    delegates.put(id, delegate);
                }
                if ("startEvent".equals(type)) {
                    startEvents.add(id);
                }
                if ("endEvent".equals(type)) {
                    endEvents.add(id);
                }
                if (isFailNode(type, label, id)) {
                    failNodes.add(id);
                }
            }
        }

        StringBuilder sb = new StringBuilder(2048);
        sb.append("BPMN process ").append(processId);
        if (name != null && !name.isBlank() && !name.equals(processId)) {
            sb.append(" (name=").append(name).append(')');
        }
        if (executable != null) {
            sb.append(" isExecutable=").append(executable);
        }
        sb.append('\n').append("Файл: ").append(fileName).append('\n');

        sb.append("Узлы (в порядке документа):\n");
        for (Map.Entry<String, String> entry : nodes.entrySet()) {
            String id = entry.getKey();
            String type = nodeTypes.get(id);
            sb.append("- ").append(type).append(' ').append(entry.getValue());
            String delegate = delegates.get(id);
            if (delegate != null) {
                sb.append(" delegateExpression=").append(delegate);
            }
            sb.append('\n');
        }

        sb.append("Переходы sequenceFlow (source→target):\n");
        for (String[] flow : flows) {
            sb.append(displayOrId(nodes, flow[0])).append(" --")
                    .append(flow[3]).append("--> ")
                    .append(displayOrId(nodes, flow[1]));
            if (!flow[2].isEmpty()) {
                sb.append(" [").append(flow[2]).append(']');
            }
            sb.append('\n');
        }

        if (!startEvents.isEmpty()) {
            sb.append("Основной путь: ").append(mainPath(startEvents.get(0), flows, nodes)).append('\n');
        }
        sb.append("Fail/ветки (условия шлюзов):\n");
        for (String[] flow : flows) {
            String type = nodeTypes.getOrDefault(flow[0], "");
            if (!flow[2].isEmpty() || (GATEWAY_TYPES.contains(type) && !isMainFlow(flow[0], flow[1], startEvents, flows))) {
                sb.append(displayOrId(nodes, flow[0]))
                        .append(flow[2].isEmpty() ? "" : " -[" + flow[2] + "]-> ")
                        .append(flow[2].isEmpty() ? " → " : "")
                        .append(displayOrId(nodes, flow[1])).append('\n');
            }
        }
        for (String fail : failNodes) {
            sb.append("Fail-узел ").append(displayOrId(nodes, fail))
                    .append(": ").append(pathToEnd(fail, flows, nodes, endEvents)).append('\n');
        }
        sb.append("Конец: ");
        if (endEvents.isEmpty()) {
            sb.append("нет endEvent");
        } else {
            List<String> displays = new ArrayList<>();
            for (String end : endEvents) {
                displays.add(displayOrId(nodes, end));
            }
            sb.append(String.join(", ", displays));
        }
        sb.append('\n');
        return sb.toString();
    }

    /** Делегат camunda/flowable: атрибут с локальным именем delegateExpression. */
    private static String delegateExpression(Element element) {
        NamedNodeMap attributes = element.getAttributes();
        for (int i = 0; i < attributes.getLength(); i++) {
            Node attribute = attributes.item(i);
            if ("delegateExpression".equals(localName(attribute))) {
                String value = attribute.getNodeValue();
                if (value != null && !value.isBlank()) {
                    return value.trim();
                }
            }
        }
        return null;
    }

    private static String condition(Element flow) {
        NodeList children = flow.getElementsByTagNameNS("*", "conditionExpression");
        if (children.getLength() == 0) {
            return "";
        }
        String text = children.item(0).getTextContent();
        return text == null ? "" : TITLE_TAG.matcher(text).replaceAll(" ").replaceAll("\\s+", " ").trim();
    }

    private static String mainPath(String start, List<String[]> flows, Map<String, String> nodes) {
        StringBuilder sb = new StringBuilder();
        Set<String> visited = new LinkedHashSet<>();
        String current = start;
        sb.append(displayOrId(nodes, current));
        visited.add(current);
        for (int guard = 0; guard <= flows.size(); guard++) {
            String next = null;
            for (String[] flow : flows) {
                if (flow[0].equals(current) && !visited.contains(flow[1])) {
                    next = flow[1];
                    break;
                }
            }
            if (next == null) {
                break;
            }
            sb.append(" → ").append(displayOrId(nodes, next));
            visited.add(next);
            current = next;
        }
        return sb.toString();
    }

    private static boolean isMainFlow(String source, String target, List<String> startEvents,
                                      List<String[]> flows) {
        if (startEvents.isEmpty()) {
            return false;
        }
        Set<String> main = new LinkedHashSet<>();
        String current = startEvents.get(0);
        main.add(current);
        for (int guard = 0; guard <= flows.size(); guard++) {
            String next = null;
            for (String[] flow : flows) {
                if (flow[0].equals(current) && !main.contains(flow[1])) {
                    next = flow[1];
                    break;
                }
            }
            if (next == null) {
                break;
            }
            main.add(next);
            current = next;
        }
        return main.contains(source) && main.contains(target);
    }

    private static String pathToEnd(String from, List<String[]> flows, Map<String, String> nodes,
                                    List<String> endEvents) {
        Set<String> visited = new LinkedHashSet<>();
        List<String> path = new ArrayList<>();
        String current = from;
        path.add(displayOrId(nodes, current));
        visited.add(current);
        for (int guard = 0; guard <= flows.size(); guard++) {
            if (endEvents.contains(current)) {
                break;
            }
            String next = null;
            for (String[] flow : flows) {
                if (flow[0].equals(current) && !visited.contains(flow[1])) {
                    next = flow[1];
                    break;
                }
            }
            if (next == null) {
                break;
            }
            path.add(displayOrId(nodes, next));
            visited.add(next);
            current = next;
        }
        return String.join(" → ", path);
    }

    private static boolean isFailNode(String type, String label, String id) {
        if (!"serviceTask".equals(type) && !"userTask".equals(type) && !"scriptTask".equals(type)) {
            return false;
        }
        String probe = ((label == null ? "" : label) + " " + id).toLowerCase(java.util.Locale.ROOT);
        return probe.contains("fail") || probe.contains("error") || probe.contains("abort")
                || probe.contains("reject") || probe.contains("неуспеш") || probe.contains("ошиб")
                || probe.contains("отказ");
    }

    private static String displayOrId(Map<String, String> nodes, String id) {
        return nodes.getOrDefault(id, id);
    }

    private static String display(String name, String id) {
        if (name == null || name.isBlank() || name.equals(id)) {
            return id;
        }
        return name + " (" + id + ")";
    }

    private static String localName(Node node) {
        String local = node.getLocalName();
        if (local != null && !local.isEmpty()) {
            return local;
        }
        String name = node.getNodeName();
        int colon = name.indexOf(':');
        return colon >= 0 ? name.substring(colon + 1) : name;
    }

    private static String attr(Element element, String localName) {
        if (element.hasAttribute(localName)) {
            return element.getAttribute(localName);
        }
        NamedNodeMap attributes = element.getAttributes();
        for (int i = 0; i < attributes.getLength(); i++) {
            Node attribute = attributes.item(i);
            if (localName.equals(localName(attribute))) {
                return attribute.getNodeValue();
            }
        }
        return null;
    }

    private static int[] processRange(List<String> lines, String processId) {
        Pattern start = Pattern.compile("<\\w*:?process\\b[^>]*\\bid\\s*=\\s*[\"']"
                + Pattern.quote(processId) + "[\"']");
        Pattern end = Pattern.compile("</\\w*:?process\\s*>");
        int startLine = 1;
        int endLine = Math.max(1, lines.size());
        for (int i = 0; i < lines.size(); i++) {
            if (start.matcher(lines.get(i)).find()) {
                startLine = i + 1;
                for (int j = i; j < lines.size(); j++) {
                    if (end.matcher(lines.get(j)).find()) {
                        endLine = j + 1;
                        break;
                    }
                }
                break;
            }
        }
        return new int[]{startLine, endLine};
    }

    private static String truncate(String text, int maxChars) {
        if (text.length() <= maxChars) {
            return text;
        }
        int cut = text.lastIndexOf('\n', maxChars);
        if (cut < maxChars / 2) {
            cut = maxChars;
        }
        return text.substring(0, cut) + "\n…";
    }

    private static String stripExtension(String fileName) {
        int dot = fileName.lastIndexOf('.');
        return dot > 0 ? fileName.substring(0, dot) : fileName;
    }
}
