#!/usr/bin/env python3
"""Fails when a stylesheet has unbalanced braces or an unterminated comment.

A missing `}` is not an error for the browser: it silently folds every later rule
into one, which is how the Webamp host lost its position (2026-09-30). Run it with
the other test suites:  python scripts/check-css.py
"""
import pathlib
import sys

def check(text: str) -> list[str]:
    problems, depth, stack, i, line = [], 0, [], 0, 1
    while i < len(text):
        if text.startswith("/*", i):
            end = text.find("*/", i + 2)
            if end < 0:
                problems.append(f"comentario sin cerrar en la línea {line}")
                break
            line += text.count("\n", i, end)
            i = end + 2
            continue
        ch = text[i]
        if ch == "\n":
            line += 1
        elif ch == "{":
            stack.append(line)
        elif ch == "}":
            if not stack:
                problems.append(f"llave de cierre sobrante en la línea {line}")
            else:
                stack.pop()
        i += 1
    problems += [f"llave abierta en la línea {n} nunca se cierra" for n in stack]
    return problems

def main() -> int:
    root = pathlib.Path(__file__).resolve().parent.parent
    failed = False
    for css in sorted(root.joinpath("src").rglob("*.css")):
        for p in check(css.read_text(encoding="utf-8")):
            print(f"{css.relative_to(root)}: {p}")
            failed = True
    if not failed:
        print("css ok")
    return 1 if failed else 0

if __name__ == "__main__":
    sys.exit(main())
