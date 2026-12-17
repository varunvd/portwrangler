# Sourced (hidden) at the start of every tape: a clean prompt in the demo machine's home.
export HOME="${PW_DEMO_ROOT:?start the demo machine first: node demo/machine.mjs start}"
# The stand-in servers started a minute ago; make them look as old as forgotten ones do.
export PORTWRANGLER_DEMO_CLOCK_SHIFT_HOURS="${PORTWRANGLER_DEMO_CLOCK_SHIFT_HOURS:-51}"
export npm_config_update_notifier=false
export PS1='\[\e[38;2;137;180;250m\]\w\[\e[0m\] \[\e[38;2;166;227;161m\]$\[\e[0m\] '
unset PROMPT_COMMAND
cd "$HOME/code" && clear
