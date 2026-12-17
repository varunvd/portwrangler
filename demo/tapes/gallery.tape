# The Product Hunt gallery screenshots (1270×760). Recorded by the Demo workflow.
# Nothing is stopped: the confirmation is answered with n.

Output demo/out/tmp/gallery.gif

Require portwrangler

Set Shell "bash"
Set FontFamily "JetBrains Mono"
Set FontSize 18
Set Width 1270
Set Height 760
Set Padding 28
Set Theme { "name": "PortWrangler", "black": "#45475a", "red": "#f38ba8", "green": "#a6e3a1", "yellow": "#f9e2af", "blue": "#89b4fa", "magenta": "#f5c2e7", "cyan": "#94e2d5", "white": "#bac2de", "brightBlack": "#7f849c", "brightRed": "#f38ba8", "brightGreen": "#a6e3a1", "brightYellow": "#f9e2af", "brightBlue": "#89b4fa", "brightMagenta": "#f5c2e7", "brightCyan": "#94e2d5", "brightWhite": "#a6adc8", "background": "#1e1e2e", "foreground": "#cdd6f4", "selection": "#585b70", "cursor": "#f5e0dc" }
Set TypingSpeed 20ms
Set CursorBlink false

Hide
Type "source demo/tapes/shell.sh"
Enter
Sleep 1s
Show

# 1. Every dev server, grouped by project.
Type "portwrangler"
Enter
Wait+Screen@20s /probably forgotten/
Sleep 1.5s
Screenshot demo/out/gallery-1-projects.png
Type "q"
Sleep 500ms
Hide
Type "clear"
Enter
Show

# 2. What is on a port, in plain words.
Type "portwrangler 3000"
Enter
Wait+Screen@20s /\[q\] quit/
Sleep 1s
Screenshot demo/out/gallery-2-port.png
Type "q"
Sleep 500ms
Hide
Type "clear"
Enter
Show

# 3. The port is busy: see what uses it, and choose.
Type "cd checkout-app"
Enter
Type "portwrangler run -- npm run dev"
Enter
Wait+Screen@20s /\[q\] cancel/
Sleep 1s
Screenshot demo/out/gallery-3-run.png
Type "q"
Sleep 500ms
Hide
Type "cd .. && clear"
Enter
Show

# 4. Clean up what looks forgotten.
Type "portwrangler clean"
Enter
Wait+Screen@20s /Enter stop selected/
Sleep 1s
Screenshot demo/out/gallery-4-clean.png

# 5. Nothing stops without a confirmation that says what will happen.
Enter
Wait+Screen@10s /y stop/
Sleep 1s
Screenshot demo/out/gallery-5-confirm.png
Type "n"
Sleep 500ms
Type "q"
Sleep 500ms
