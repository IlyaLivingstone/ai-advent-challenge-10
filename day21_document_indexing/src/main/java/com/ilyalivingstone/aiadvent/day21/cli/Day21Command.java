package com.ilyalivingstone.aiadvent.day21.cli;

/**
 * Контракт CLI-команды дня 21. Новые компоненты (index/analysis) добавляют
 * класс с публичным конструктором без аргументов; {@link Day21Cli} находит
 * его по имени, поэтому регистрационный файл менять не нужно.
 */
public interface Day21Command {

    /**
     * Выполняет команду.
     *
     * @param args аргументы без имени команды
     * @return код возврата процесса: 0 — успех
     * @throws Exception любая ошибка; CLI печатает сообщение и код
     */
    int run(String[] args) throws Exception;
}
