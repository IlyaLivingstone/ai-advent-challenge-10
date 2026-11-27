package com.ilyalivingstone.aiadvent.day20.orchestration.domain;

/** Некорректный запрос к mock CRM (пустой id, неверный subject/priority). */
public class CrmValidationException extends RuntimeException {

    public CrmValidationException(String message) {
        super(message);
    }
}
