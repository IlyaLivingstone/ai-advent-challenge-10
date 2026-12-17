"""Make a short, credential-free video from a successful Day 33 QA transcript."""
import re
import subprocess
import sys
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory


def get(pattern, text):
    match = re.search(pattern, text, re.MULTILINE)
    if not match:
        raise ValueError(f'No verified QA evidence for {pattern}')
    return match.groups()


def timestamp(seconds):
    return f'0:{seconds // 60:02}:{seconds % 60:02}.00'


def main(source, output):
    text = Path(source).read_text()
    required = ('PASS: тестовые контейнеры, сети и тома удалены', 'PASS: после восстановления API и Observer',
                'PROMETHEUS: http_429=2, http_5xx=2; up=1', 'TG: Ежедневная сводка Second Brain')
    for line in required:
        if line not in text:
            raise ValueError('Refusing to render an incomplete QA run')
    sections = []

    def card(duration, badge, title, lead, notes):
        sections.append((duration, badge, title, lead, notes))

    card(7, 'SECOND BRAIN  /  DAY 33', 'Как устроен мониторинг модели',
         'Чат → DeepSeek → метрики → наблюдатель',
         ['Запись по фактическому прогону на изолированном Docker-стенде.',
          'DeepSeek и Telegram заменены локальными HTTP-имитациями.',
          'Наблюдатель читает PostgreSQL через API и отдельно проверяет скрейп.'])
    for label, badge, notes in (
            ('до сбоя', '01  /  НОРМА', ['Ответ чата дошёл через SSE и сохранился в истории.',
                                         'Учтены и buffered JSON usage, и terminal SSE usage.']),
            ('во время сбоя', '02  /  ИНЦИДЕНТ', ['Локальный мок ответил дважды 429 и дважды 503.',
                                                'Prometheus: 2 × http_429, 2 × http_5xx. Скрейп API оставался UP.',
                                                'Telegram-мок принял алерты доли ошибок и задержки p95.']),
            ('после восстановления', '03  /  ВОССТАНОВЛЕНИЕ', ['Пустое окно не сняло алерт. Восстановление — после двух успехов.',
                                                             'За весь прогон осталось 4 ошибки из 10 попыток.'])):
        attempts, errors, cost, p95 = get(rf'^СВЕРКА {label}: (\d+) попыток, (\d+) ошибок, ([\d.]+) USD, p95 ([\d.]+) мс$', text)
        card(10, badge, 'Вопрос в Telegram-моке: «Что происходит?»',
             f'Попытки: {attempts}  /  Ошибки: {errors}  /  p95 {Decimal(p95):.2f} мс',
             ['Ответ сверен с внутренним API за те же 35 секунд.', f'Измеренный расход в API за окно: {cost} USD.', *notes])
    (warn,) = get(r'^Расход: [\d.]+ USD · стоимость известна[^\n]+?Использовано не менее ([\d.]+)% из 0\.0001 USD', text)
    (_, critical) = get(r'^TG: КРИТИЧНО: дневной бюджет LLM\n([^\n]+)\n[^\n]+?Использовано не менее ([\d.]+)% из 0\.0001 USD', text)
    card(10, '04  /  ПРОВЕРКА РАСХОДА', 'Дневной бюджет и топы',
         f'{warn}% — предупреждение  →  {critical}% — критично',
         ['Итог: 0.000122 USD известного расхода, покрытие 6 из 10 попыток.',
          '4 вызова без usage не считаются бесплатными.',
          'Наиболее дорогой измеренный ход из базовой серии: 0.000029 USD.',
          'Топ по времени выделил четыре искусственно замедленные ошибки.'])
    card(9, '05  /  УСТОЙЧИВОСТЬ', 'API и наблюдатель перезапущены',
         'Алерты восстановились, бюджет и история сохранились',
         ['При остановке API: алерты health и скрейпа, чисел в ответе нет.',
          'После старта: восстановление двух проверок, отчёт не задублирован.',
          'Старая и новая версии чата прошли регрессию. Стенд очищен.',
          'Это проверка на синтетике, а не демонстрация прод-сервиса.'])

    styles = '''[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
ScaledBorderAndShadow: yes
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Tag,Arial,29,&H00C9EE6F,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,2,0,1,0,0,7,0,0,0,1
Style: Title,Arial,54,&H00F3F4EC,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
Style: Lead,Arial,46,&H00C9EE6F,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
Style: Copy,Arial,34,&H00EAF3E2,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
Style: Muted,Arial,26,&H00AEA39B,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
'''
    t = 0
    lines = [styles]
    for i, (span, badge, title, lead, notes) in enumerate(sections, 1):
        def place(style, y, value):
            lines.append(f'Dialogue: 0,{timestamp(t)},{timestamp(t + span)},{style},,0,0,0,,{{\\pos(124,{y})}}{value}\n')
        place('Tag', 95, badge)
        place('Title', 166, title)
        place('Lead', 352, lead)
        for j, line in enumerate(notes):
            place('Copy', 475 + 67 * j, f'•  {line}')
        place('Muted', 979, f'{i:02} / {len(sections):02}    ·    ФАКТИЧЕСКИЙ QA-ТРАНСКРИПТ    /    СИНТЕТИЧЕСКИЙ СТЕНД    /    UTC')
        t += span
    with TemporaryDirectory(prefix='day33-qa-demo-') as tmp:
        Path(tmp, 'cards.ass').write_text(''.join(lines))
        subprocess.run(['ffmpeg', '-nostdin', '-n', '-v', 'error', '-f', 'lavfi', '-i',
                        f'color=c=0x101b23:s=1920x1080:r=30:d={t}', '-vf',
                        'drawbox=x=103:y=315:w=1715:h=520:c=0x192a34:t=fill,'
                        'drawbox=x=103:y=315:w=5:h=520:c=0x6feed0:t=fill,'
                        'drawbox=x=103:y=939:w=1715:h=1:c=0x52636c:t=fill,ass=cards.ass',
                        '-an', '-c:v', 'libx264', '-crf', '22', '-preset', 'fast', '-pix_fmt', 'yuv420p',
                        '-movflags', '+faststart', str(Path(output).resolve())], check=True, cwd=tmp)


if __name__ == '__main__':
    main(*sys.argv[1:])
