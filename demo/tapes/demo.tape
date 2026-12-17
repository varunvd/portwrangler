# The 15-second demo: a messy machine, cleaned up. Used in the README, on the site and on
# Product Hunt. Recorded by the Demo workflow (see demo/README.md).

Output demo/out/demo.gif
Output demo/out/demo.mp4

Require portwrangler

Set Shell "bash"
Set FontFamily "JetBrains Mono"
Set FontSize 18
Set Width 1270
Set Height 760
Set Padding 28
Set Theme { "name": "PortWrangler", "black": "#45475a", "red": "#f38ba8", "green": "#a6e3a1", "yellow": "#f9e2af", "blue": "#89b4fa", "magenta": "#f5c2e7", "cyan": "#94e2d5", "white": "#bac2de", "brightBlack": "#7f849c", "brightRed": "#f38ba8", "brightGreen": "#a6e3a1", "brightYellow": "#f9e2af", "brightBlue": "#89b4fa", "brightMagenta": "#f5c2e7", "brightCyan": "#94e2d5", "brightWhite": "#a6adc8", "background": "#1e1e2e", "foreground": "#cdd6f4", "selection": "#585b70", "cursor": "#f5e0dc" }
Set TypingSpeed 45ms
Set CursorBlink false

Hide
Type "source demo/tapes/shell.sh"
Enter
Sleep 1s
Show

# Everything listening, grouped by project. Four things look forgotten.
Type "portwrangler"
Sleep 300ms
Enter
Wait+Screen@20s /probably forgotten/
Sleep 2.2s
Down 3
Sleep 1.2s
Type "f"
Sleep 1.8s
Type "q"
Sleep 400ms

# Pick the forgotten ones (all are selected) and stop them.
Type "portwrangler clean"
Sleep 300ms
Enter
Wait+Screen@20s /Enter stop selected/
Sleep 1.8s
Enter
Wait+Screen@10s /y stop/
Sleep 1.4s
Type "y"
Wait+Screen@40s /freed\.|Nothing was stopped/
Sleep 2.2s

# What is left is what is in use.
Type "portwrangler"
Sleep 300ms
Enter
Wait+Screen@20s /services/
Sleep 2.2s
Type "q"
Sleep 300ms
