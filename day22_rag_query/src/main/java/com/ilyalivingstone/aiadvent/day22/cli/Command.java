package com.ilyalivingstone.aiadvent.day22.cli;

import java.util.Set;

/**
 * Контракт CLI-команды Day 22.
 *
 * <p>{@link Day22Cli} находит команду по имени, парсит общий {@link Args} с
 * учётом {@link #valueOptions()}/{@link #flagOptions()} этой команды и
 * передаёт результат в {@link #run(Args)}. Флаги {@code -h/--help}
 * обрабатываются парсером всегда.</p>
 */
public interface Command {

    /**
     * Выполняет команду.
     *
     * @param args аргументы без имени команды
     * @return код возврата процесса: 0 — успех
     * @throws Exception любая ошибка; {@link Day22Cli} преобразует её в exit code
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
