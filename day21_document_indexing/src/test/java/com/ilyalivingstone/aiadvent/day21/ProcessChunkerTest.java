package com.ilyalivingstone.aiadvent.day21;

import com.ilyalivingstone.aiadvent.day21.chunk.ProcessChunker;
import com.ilyalivingstone.aiadvent.day21.model.RawChunk;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ProcessChunkerTest {

    private static final String BPMN = """
            <?xml version="1.0" encoding="UTF-8"?>
            <bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
                              xmlns:camunda="http://camunda.org/schema/1.0/bpmn">
              <bpmn:process id="DemoProcess" name="DemoProcess" isExecutable="true">
                <bpmn:startEvent id="StartEvent_1"/>
                <bpmn:serviceTask id="Activity_validate" name="Validate"
                                  camunda:delegateExpression="${demoValidateProcess}"/>
                <bpmn:exclusiveGateway id="Gateway_eligible" name="eligible?"/>
                <bpmn:serviceTask id="Activity_register" name="Register"
                                  camunda:delegateExpression="${demoRegisterProcess}"/>
                <bpmn:serviceTask id="Activity_fail" name="FailFinalize"
                                  camunda:delegateExpression="${demoFailFinalizeProcess}"/>
                <bpmn:endEvent id="EndEvent_1"/>
                <bpmn:sequenceFlow id="Flow_start" sourceRef="StartEvent_1" targetRef="Activity_validate"/>
                <bpmn:sequenceFlow id="Flow_validate" sourceRef="Activity_validate" targetRef="Gateway_eligible"/>
                <bpmn:sequenceFlow id="Flow_ok" sourceRef="Gateway_eligible" targetRef="Activity_register">
                  <bpmn:conditionExpression>${eligible=="true"}</bpmn:conditionExpression>
                </bpmn:sequenceFlow>
                <bpmn:sequenceFlow id="Flow_fail" sourceRef="Gateway_eligible" targetRef="Activity_fail">
                  <bpmn:conditionExpression>${eligible=="false"}</bpmn:conditionExpression>
                </bpmn:sequenceFlow>
                <bpmn:sequenceFlow id="Flow_end" sourceRef="Activity_register" targetRef="EndEvent_1"/>
                <bpmn:sequenceFlow id="Flow_fail_end" sourceRef="Activity_fail" targetRef="EndEvent_1"/>
              </bpmn:process>
            </bpmn:definitions>
            """;

    @Test
    void summarizesTasksGatewaysConditionsAndOrder() {
        List<RawChunk> chunks = new ProcessChunker(6000).chunk("DemoProcess.bpmn", BPMN);
        assertEquals(1, chunks.size());
        RawChunk chunk = chunks.get(0);
        assertEquals("process", chunk.symbolKind());
        assertEquals("DemoProcess", chunk.symbol());
        assertTrue(chunk.startLine() < chunk.endLine());
        assertTrue(chunk.title().contains("DemoProcess"));
        String text = chunk.text();
        assertTrue(text.contains("BPMN process DemoProcess"), text);
        assertTrue(text.contains("isExecutable=true"), text);
        assertTrue(text.contains("delegateExpression=${demoValidateProcess}"), text);
        assertTrue(text.contains("${eligible==\"true\"}"), text);
        assertTrue(text.contains("${eligible==\"false\"}"), text);
        assertTrue(text.contains("FailFinalize"), text);
        assertTrue(text.contains("Основной путь"), text);
        assertTrue(text.contains("Fail-узел"), text);
        assertTrue(text.contains("Конец: EndEvent_1"), text);
        assertTrue(text.indexOf("Validate") < text.indexOf("Register"));
        assertFalse(text.contains("bpmndi"));
    }

    @Test
    void malformedBpmnFallsBackWithoutBreakingSchema() {
        List<RawChunk> chunks = new ProcessChunker(6000).chunk("Broken.bpmn", "<bpmn:definitions>");
        assertEquals(1, chunks.size());
        assertEquals("process", chunks.get(0).symbolKind());
        assertTrue(chunks.get(0).note().startsWith("parse_error:"));
        assertTrue(chunks.get(0).text().contains("Broken"));
        assertEquals(1, chunks.get(0).startLine());
    }
}
