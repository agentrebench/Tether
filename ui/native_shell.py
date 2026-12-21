"""Optional native zsh handoff. No permanent startup or keymap changes."""
import shlex


def zsh_link(control: str) -> str:
    """Load after the user's normal login files, for this native PTY only.

    One private request slot belongs to the host. It can contain only a
    directory chosen in AppKit or a one-use ID for lifting the ZLE buffer.
    The PTY receives one bound function key, never a command or a Return.
    """
    return "_tether_slot=" + shlex.quote(control) + "\n" + r'''
autoload -Uz add-zsh-hook add-zle-hook-widget
_tether_exec() { builtin printf '\033]777;tether;1;shell;begin\007' }
_tether_done() { builtin printf '\033]777;tether;1;shell;end;%d\007' "$?" }
_tether_editing() { builtin printf '\033]777;tether;1;shell;editing\007' }
_tether_left() { builtin printf '\033]777;tether;1;shell;left\007' }
_tether_handoff() {
    emulate -L zsh
    setopt extendedglob
    [[ -r $_tether_slot && -f $_tether_slot && ! -h $_tether_slot ]] || return 0
    local packet="$(<"$_tether_slot")" reply
    /bin/rm -f -- "$_tether_slot" || return 0
    case $packet in
        C/*)
            if builtin cd -- "${packet[2,-1]}"; then
                builtin printf '\033]777;tether;1;shell;moved\007'
                zle reset-prompt
            else
                builtin printf '\033]777;tether;1;shell;failed\007'
            fi
            ;;
        L*)
            [[ ${packet[2,-1]} == [0-9a-f]## ]] || return 0
            if (( ${#BUFFER} > 8192 )); then
                builtin printf '\033]777;tether;1;shell;long\007'
                return 0
            fi
            reply=$(builtin print -rn -- "$BUFFER" | /usr/bin/base64) || return 0
            builtin printf '\033]777;tether;1;shell;line;%s;%s\007' "${packet[2,-1]}" "${reply//$'\n'/}"
            BUFFER=''
            zle -R
            ;;
    esac
}
add-zsh-hook preexec _tether_exec
add-zsh-hook precmd _tether_done
add-zle-hook-widget line-init _tether_editing
add-zle-hook-widget line-finish _tether_left
zle -N _tether_handoff
bindkey -M emacs $'\e[777;1~' _tether_handoff
bindkey -M viins $'\e[777;1~' _tether_handoff
bindkey -M vicmd $'\e[777;1~' _tether_handoff
'''
