#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "$0")"
plugin=Emby.Plugins.MultiWindow.dll
# Cache version of the Emby Web entry scripts.
version=1.4.10
data=${EMBY_DATA_DIR:-/var/lib/emby}
index="${EMBY_WEB_DIR:-/opt/emby-server/system/dashboard-ui}/index.html"
base=${EMBY_LOCAL_URL:-http://127.0.0.1:8096}
base=${base%/}
endpoint="$base/emby/MultiWindow"
destination="$data/plugins/$plugin"
service=emby-server
mode=${1:-install}
if (( $# > 1 )) || [[ $mode != install && $mode != --no-web && $mode != --remove-web ]]; then
    echo '用法：sudo bash install-linux.sh [--no-web | --remove-web]' >&2
    exit 2
fi
if [[ $EUID != 0 || ! -d "$data/plugins" || -L "$destination" || ( -e $destination && ! -f $destination ) ]]; then
    echo '请用 sudo 运行安装脚本，并检查 Emby 插件目录。' >&2
    exit 1
fi
if [[ $mode != --remove-web && ! -f $plugin ]]; then
    echo "请将 $plugin 与安装脚本放在同一目录中。" >&2
    exit 1
fi
if [[ $mode != --no-web ]]; then
    command -v python3 >/dev/null
    if [[ ! -f patch-web.py || ! -f $index || -L $index ]]; then
        echo '请检查 patch-web.py 和 EMBY_WEB_DIR 下的 index.html。仅安装 DLL 可用 --no-web。' >&2
        exit 1
    fi
fi

fetch() { curl -fsS --max-time 5 "$1"; }
healthy() {
    local content asset
    fetch "$base/emby/System/Info/Public" | grep '"Version"' >/dev/null || return 1
    if [[ $mode != --remove-web ]]; then
        fetch "$endpoint/index.html" | grep -F 'data-multi-window="web"' >/dev/null || return 1
        fetch "$endpoint/guard.js" | grep -F 'window.MWGuard' >/dev/null || return 1
        fetch "$endpoint/portraitfit.js" | grep -F 'EmbyPortraitFit' >/dev/null || return 1
        fetch "$endpoint/original-clip.js" | grep -F 'EmbyOriginalClip' >/dev/null || return 1
    fi
    if [[ $mode != --no-web ]]; then
        content=$(fetch "$base/web/index.html") || return 1
        [[ $content =~ \<[/][bB][oO][dD][yY][[:space:]]*\> ]] || return 1
        if [[ $mode == --remove-web ]]; then
            [[ $content != *'<!-- EmbyMultiWindow:start -->'* ]] || return 1
        else
            for asset in bridge.js entry.js entry.css; do
                [[ $content == *"../emby/MultiWindow/$asset?v=$version"* ]] || return 1
                fetch "$endpoint/$asset?v=$version" >/dev/null || return 1
            done
        fi
    fi
}
command -v curl >/dev/null
systemctl is-active --quiet "$service"
fetch "$base/emby/System/Info/Public" | grep '"Version"' >/dev/null

work=$(mktemp -d "$data/.multiwindow-install.XXXXXXXX")
web_stage=
install_dll=no
cleanup() {
    if [[ -n $web_stage ]]; then rm -f -- "$web_stage"; fi
    rm -f -- "$work/new" "$work/index.new" "$work/index.source"
    rmdir --ignore-fail-on-non-empty "$work"
}
trap cleanup EXIT
trap 'exit 1' INT TERM

if [[ $mode != --no-web ]]; then
    cp -p -- "$index" "$work/index.source"
    if [[ $mode == --remove-web ]]; then
        python3 patch-web.py "$work/index.source" --remove > "$work/index.new"
    else
        python3 patch-web.py "$work/index.source" --install "$version" > "$work/index.new"
    fi
    if ! cmp -s "$work/index.source" "$work/index.new"; then
        mv -- "$work/index.source" "$work/index.previous"
        echo "网页已备份到 $work/index.previous"
        # Stage next to index.html so renaming is atomic even on a separate volume.
        web_stage=$(mktemp "$index.multiwindow.XXXXXXXX")
        cp -p -- "$work/index.previous" "$web_stage"
        cat "$work/index.new" > "$web_stage"
    fi
fi
if [[ $mode != --remove-web ]] && ! cmp -s "$plugin" "$destination"; then
    install_dll=yes
    install -m 0644 "$plugin" "$work/new"
    if [[ -f "$destination" ]]; then
        cp -p -- "$destination" "$work/previous"
        chown --reference="$work/previous" "$work/new"
        chmod --reference="$work/previous" "$work/new"
        echo "旧版 DLL 已备份到 $work/previous"
    fi
fi
if [[ -z $web_stage && ! -f $work/new ]]; then
    if [[ $mode == --remove-web ]]; then
        echo '未找到需要移除的多画面入口。'
        exit 0
    elif healthy 2>/dev/null; then
        echo '已安装相同版本，服务运行正常。'
        exit 0
    fi
fi

restore() {
    trap - EXIT INT TERM
    echo '安装或启动检查失败，正在恢复原来的插件和网页。' >&2
    systemctl stop "$service"
    if [[ -n $web_stage && -f $work/index.previous && ! -e $web_stage ]]; then
        if cmp -s "$work/index.new" "$index"; then
            web_stage=$(mktemp "$index.multiwindow.XXXXXXXX")
            cp -p -- "$work/index.previous" "$web_stage"
            mv -f -- "$web_stage" "$index"
        else
            echo "网页已被其他程序修改，保留当前内容。原备份位于 $work/index.previous" >&2
        fi
    fi
    if [[ $install_dll == yes && ! -f $work/new ]] && cmp -s "$plugin" "$destination"; then
        if [[ -f $work/previous ]]; then
            cp -p -- "$work/previous" "$destination"
        else
            mv -- "$destination" "$work/failed"
        fi
    fi
    systemctl start "$service"
    cleanup
    exit 1
}
trap restore EXIT
systemctl stop "$service"
if [[ -n $web_stage ]]; then
    [[ ! -L $index ]]
    cmp -s "$index" "$work/index.previous"
    mv -f -- "$web_stage" "$index"
fi
if [[ $install_dll == yes ]]; then
    if [[ -f $work/previous ]]; then
        [[ ! -L $destination ]]
        cmp -s "$destination" "$work/previous"
    else
        [[ ! -e $destination && ! -L $destination ]]
    fi
    mv -f -- "$work/new" "$destination"
fi
systemctl start "$service"
for attempt in {1..60}; do
    if healthy 2>/dev/null; then
        trap cleanup EXIT
        if [[ $mode == --remove-web ]]; then
            echo '已移除多画面网页入口，保留插件和播放器。'
        else
            echo "多画面插件已安装。服务器本机地址为 $endpoint/index.html"
        fi
        exit 0
    fi
    sleep 1
done
exit 1
