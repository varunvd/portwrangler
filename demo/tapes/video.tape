# The Product Hunt video (about 50 seconds, 1920×1080). Recorded by the Demo workflow.

Output demo/out/video.mp4

Require portwrangler

Set Shell "bash"
Set FontFamily "JetBrains Mono"
Set FontSize 26
Set Width 1920
Set Height 1080
Set Padding 40
Set Theme { "name": "PortWrangler", "black": "#45475a", "red": "#f38ba8", "green": "#a6e3a1", "yellow": "#f9e2af", "blue": "#89b4fa", "magenta": "#f5c2e7", "cyan": "#94e2d5", "white": "#bac2de", "brightBlack": "#7f849c", "brightRed": "#f38ba8", "brightGreen": "#a6e3a1", "brightYellow": "#f9e2af", "brightBlue": "#89b4fa", "brightMagenta": "#f5c2e7", "brightCyan": "#94e2d5", "brightWhite": "#a6adc8", "background": "#1e1e2e", "foreground": "#cdd6f4", "selection": "#585b70", "cursor": "#f5e0dc" }
Set TypingSpeed 55ms
Set CursorBlink false

Hide
Type "source demo/tapes/shell.sh"
Enter
Sleep 1s
Show

# Everything listening on this machine, grouped by project.
Type "portwrangler"
Sleep 400ms
Enter
Wait+Screen@20s /probably forgotten/
Sleep 3s
Down 2
Sleep 1s
Down 2
Sleep 1.5s

# Filter, list by port, show only what looks forgotten.
Type "/"
Sleep 300ms
Type "shop"
Sleep 2s
Escape
Sleep 800ms
Type "g"
Sleep 2s
Type "g"
Sleep 800ms
Type "f"
Sleep 2.2s
Type "f"
Sleep 800ms

# Restart re-runs the captured command, after showing it.
Type "/"
Sleep 300ms
Type "next"
Sleep 600ms
Enter
Sleep 800ms
Type "r"
Wait+Screen@10s /y restart/
Sleep 2.5s
Type "n"
Sleep 800ms
Type "q"
Sleep 500ms

# One port, in plain words.
Type "portwrangler 3000"
Sleep 300ms
Enter
Wait+Screen@20s /\[q\] quit/
Sleep 3s
Type "q"
Sleep 600ms

# Start a dev server whose port is taken: see what has it, start on the next free port.
Type "cd checkout-app"
Enter
Type "portwrangler run -- npm run dev"
Sleep 300ms
Enter
Wait+Screen@20s /\[q\] cancel/
Sleep 2.5s
Type "n"
Wait+Screen@30s /ready on/
Sleep 2.5s
Ctrl+C
Sleep 1.2s
Type "cd .."
Enter

# Clean up everything that looks forgotten.
Type "portwrangler clean"
Sleep 300ms
Enter
Wait+Screen@20s /Enter stop selected/
Sleep 2s
Enter
Wait+Screen@10s /y stop/
Sleep 2s
Type "y"
Wait+Screen@40s /freed\.|Nothing was stopped/
Sleep 3s

Type "portwrangler"
Sleep 300ms
Enter
Wait+Screen@20s /f forgotten/
# End on the cleaned-up list.
Sleep 3s
