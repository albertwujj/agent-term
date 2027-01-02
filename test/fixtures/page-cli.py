"""A CLI as Claude Code and Codex start: page-cli.py <claude|codex> <folder> [arguments].

It takes pastes from the first, before it has a prompt, and sets its title only once it
has one: Claude Code just before it draws it, Codex a second later, the folder's name. <name>.asks in the
folder has it ask something first, as whether to trust the folder; <name>.updates has it
offer an update, and leave. Either is asked once, and what comes before the answer is
lost. Writes <name>.cwd and <name>.args as it starts, and adds each prompt it is sent to
<name>.heard, as JSON.
"""
import json
import os
import sys
import termios
import time
import tty

name, folder = sys.argv[1:3]
at = lambda what: os.path.join(folder, name + "." + what)
say = lambda text: os.write(1, text.replace("\n", "\r\n").encode())
title = lambda text: say("\x1b]0;" + text + "\x07")
BOX = {"claude": "❯ ", "codex": "› "}[name]
PLACEHOLDER = "\x1b[2mAsk anything\x1b[22m\x1b[12D"

with open(at("cwd"), "w") as out:
    out.write(os.getcwd() + "\n")
with open(at("args.part"), "w") as out:
    out.writelines(one + "\n" for one in sys.argv[3:])
os.rename(at("args.part"), at("args"))

saved = termios.tcgetattr(0)
tty.setraw(0)


def leave(text=""):
    say("\x1b[?2004l\n" + text)
    termios.tcsetattr(0, termios.TCSADRAIN, saved)
    sys.exit(0)


def asked(what, text):
    if not os.path.exists(at(what)):
        return False
    os.remove(at(what))
    say(text)
    while os.read(0, 65536) not in (b"\r", b"1", b"2"):
        pass
    say("\n")
    return True


say("\x1b[?2004h\x1b[?1004l")
if asked("updates", "Update available\n› 1. Update now\n  2. Skip\n"):
    leave("Updated. Start " + name + " again.\n")
asked("asks", "Trust this folder?\n ❯ No, exit\n   Yes\n")
if name == "claude":
    title("✳ Claude Code")
say("%s is here, %d wide\n" % (name, os.get_terminal_size(0).columns))
say(BOX + PLACEHOLDER)
if name == "codex":
    time.sleep(1)
    title(os.path.basename(os.getcwd()))

typed = ""
pasting = False
while True:
    data = os.read(0, 65536).decode("utf8", "ignore")
    while data:
        if data.startswith("\x1b[200~") or data.startswith("\x1b[201~"):
            pasting = data.startswith("\x1b[200~")
            data = data[6:]
            continue
        key, data = data[0], data[1:]
        if key == "\r" and not pasting:
            if typed == "/exit":
                leave()
            with open(at("heard"), "a") as out:
                out.write(json.dumps(typed) + "\n")
            say("\nheard: " + typed.split("\n")[-1] + "\n" + BOX + PLACEHOLDER)
            typed = ""
        elif key in "\x03\x04":
            leave()
        elif key == "\x1b":
            data = ""  # a report, as of the focus
        else:
            key = "\n" if key == "\r" else key
            say(("" if typed else "\x1b[K") + ("\n  " if key == "\n" else key))
            typed += key
