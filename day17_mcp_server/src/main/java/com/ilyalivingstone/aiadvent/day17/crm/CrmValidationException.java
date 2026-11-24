package com.ilyalivingstone.aiadvent.day17.crm;

/** Некорректный запрос к mock CRM API (пустой id, неизвестный status и т.п.). */
public class CrmValidationException extends RuntimeException {
    public CrmValidationException(String message) {
        super(message);
    }
}
