package com.ilyalivingstone.aiadvent.day24.cli;

import java.util.Set;

/** Контракт CLI-команды Day 24. */
public interface Command {

    /**
     * Выполняет команду.
     *
     * @param args аргументы без имени команды
     * @return код возврата процесса: 0 — успех
     * @throws Exception любая ошибка; {@link com.ilyalivingstone.aiadvent.day24.Day24Cli}
     *                   преобразует её в exit code
     */
    int run(Args args) throws Exception;

    /** Многострочная подсказка для {@code --help}. */
    String usage();

    /** Опции команды, требующие значения. */
    default Set<String> valueOptions() {
        return Set.of();
    }

    /** Флаги команды (без {@code help}: он добавляется парсером). */
    default Set<String> flagOptions() {
        return Set.of();
    }
}
