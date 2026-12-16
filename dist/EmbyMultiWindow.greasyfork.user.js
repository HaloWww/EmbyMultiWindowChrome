// ==UserScript==
// @name         Emby Multi Window
// @name:zh-CN   Emby 多画面播放器
// @namespace    https://github.com/HaloWww/EmbyMultiWindowChrome
// @version      0.8.4
// @author       HaloWww (westmelon)
// @license      All Rights Reserved
// @description  每窗最多四路，满四路自动新建窗口，支持自动布局、独立缩放与静音、进度接续和 MP4 原片缓存循环
// @match        http://*/web/*
// @match        https://*/web/*
// @match        http://*/*/web/*
// @match        https://*/*/web/*
// @run-at       document-start
// @noframes
// @sandbox      JavaScript
// @grant        unsafeWindow
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_addValueChangeListener
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @grant        GM_addStyle
// @grant        GM_getResourceText
// @connect      *
// @homepageURL  https://github.com/HaloWww/EmbyMultiWindowChrome
// @require      https://cdn.jsdelivr.net/npm/hls.js@1.7.0-beta.2/dist/hls.min.js#sha256=EVhWL1k+LlZQuzgsf7rlEJDObvfecvdAZxS3uoMdvbE=
// @resource     embyHlsWorker https://cdn.jsdelivr.net/npm/hls.js@1.7.0-beta.2/dist/hls.worker.js#sha256=7d3qaLAflJL3WzNZnO87FSLoamaZQeCfgsN5tUZg56Q=
// ==/UserScript==

(function () {
'use strict';
const VERSION = "0.8.4";
/* Bundled HLS.js license:
Copyright (c) 2017 Dailymotion (http://www.dailymotion.com)

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.

src/remux/mp4-generator.js and src/demux/exp-golomb.ts implementation in this project
are derived from the HLS library for video.js (https://github.com/videojs/videojs-contrib-hls)

That work is also covered by the Apache 2 License, following copyright:
Copyright (c) 2013-2015 Brightcove


THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

*/
const window = unsafeWindow;
const document = window.document;
const location = window.location;
const fetch = gmFetch;
const WORKER_SOURCE = GM_getResourceText('embyHlsWorker');
const PLAYER_HTML = "<!doctype html>\n<html lang=\"zh-CN\">\n<head>\n    <meta charset=\"utf-8\">\n    <meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n    <title>&#8203;</title>\n    <link rel=\"stylesheet\" href=\"player.css\">\n</head>\n<body>\n    <main id=\"stage\" aria-live=\"polite\">\n        <div id=\"grid\"></div>\n        <div id=\"windowTools\">\n            <label class=\"layout-control\" id=\"layoutControl\" hidden>\n                <span>布局</span>\n                <select id=\"layoutMode\" aria-label=\"画面布局\" title=\"画面布局\">\n                    <option value=\"auto\">自动</option>\n                    <option value=\"grid\">网格</option>\n                    <option value=\"column\">单列竖排</option>\n                </select>\n            </label>\n            <button id=\"newWindow\" type=\"button\" title=\"新建一个独立的多画面窗口\" aria-label=\"新建窗口\">\n                <span aria-hidden=\"true\">＋</span>\n            </button>\n            <button id=\"fullscreen\" type=\"button\" title=\"全屏（F / 双击画面）\" aria-label=\"全屏\" aria-pressed=\"false\">⛶</button>\n        </div>\n        <div id=\"empty\">\n            <div class=\"empty-icon\">▦</div>\n            <div>在 Emby 视频详情页或播放页点击“加入更多画面”</div>\n        </div>\n        <div id=\"toast\" role=\"status\"></div>\n    </main>\n    <script src=\"hls.js\"></script>\n    <script src=\"portraitfit.js\"></script>\n    <script src=\"original-clip.js\"></script>\n    <script src=\"player.js\"></script>\n</body>\n</html>\n";
const PLAYER_CSS = ":root {\n    color-scheme: dark;\n    --preview-width: 280px;\n    background: #080808;\n}\n\n* {\n    box-sizing: border-box;\n}\n\nhtml,\nbody,\n#stage {\n    width: 100%;\n    height: 100%;\n    margin: 0;\n    overflow: hidden;\n}\n\nbody {\n    color: #fff;\n    background: #080808;\n    font-family: system-ui, -apple-system, \"Segoe UI\", sans-serif;\n}\n\n#stage {\n    position: relative;\n}\n\n#stage.controls-hidden {\n    cursor: none;\n}\n\n#grid {\n    display: grid;\n    width: 100%;\n    height: 100%;\n    gap: 1px;\n    padding: 0;\n}\n\n#windowTools {\n    position: fixed;\n    top: 7px;\n    right: 43px;\n    z-index: 12;\n    display: flex;\n    align-items: center;\n    gap: 6px;\n    transition: opacity .18s ease;\n}\n\n#windowTools button {\n    display: inline-flex;\n    width: 30px;\n    height: 30px;\n    align-items: center;\n    justify-content: center;\n    gap: 5px;\n    padding: 0;\n    border: 1px solid rgba(255, 255, 255, .2);\n    border-radius: 999px;\n    color: rgba(255, 255, 255, .9);\n    background: rgba(12, 12, 12, .78);\n    box-shadow: 0 3px 12px rgba(0, 0, 0, .28);\n    font: 18px/1 system-ui, sans-serif;\n    backdrop-filter: blur(7px);\n    cursor: pointer;\n}\n\n#windowTools button:hover {\n    border-color: rgba(117, 204, 111, .72);\n    background: rgba(24, 24, 24, .94);\n}\n\n#windowTools button:disabled {\n    opacity: .55;\n    cursor: wait;\n}\n\n#windowTools button[hidden] { display: none; }\n\n#windowTools .layout-control {\n    display: inline-flex;\n    height: 30px;\n    align-items: center;\n    gap: 4px;\n    padding: 0 7px;\n    border: 1px solid rgba(255, 255, 255, .2);\n    border-radius: 999px;\n    background: rgba(12, 12, 12, .88);\n    box-shadow: 0 3px 12px rgba(0, 0, 0, .28);\n    font-size: 12px;\n    white-space: nowrap;\n}\n\n#windowTools .layout-control[hidden] { display: none; }\n\n#layoutMode {\n    min-width: 0;\n    min-height: 0;\n    height: 28px;\n    padding: 0 2px;\n    border: 0;\n    border-radius: 4px;\n    color: #fff;\n    background: transparent;\n    font: inherit;\n    cursor: pointer;\n}\n\n#layoutMode option { background: #151515; color: white; }\n\n#layoutMode:focus-visible {\n    outline: 2px solid #75cc6f;\n    outline-offset: 1px;\n}\n\n#stage:fullscreen { background: #000; }\n\n#empty {\n    position: absolute;\n    inset: 0;\n    display: flex;\n    flex-direction: column;\n    align-items: center;\n    justify-content: center;\n    gap: 14px;\n    color: #aaa;\n    font-size: 15px;\n    text-align: center;\n}\n\n#empty[hidden] {\n    display: none;\n}\n\n.empty-icon {\n    color: #52b54b;\n    font-size: 44px;\n}\n\n.tile {\n    position: relative;\n    container-type: size;\n    min-width: 0;\n    min-height: 0;\n    overflow: hidden;\n    border: 0;\n    border-radius: 0;\n    background: #000;\n}\n\n.tile video {\n    display: block;\n    touch-action: none;\n    user-select: none;\n    -webkit-user-select: none;\n    -webkit-touch-callout: none;\n    width: 100%;\n    height: 100%;\n    background: #000;\n    object-fit: contain;\n}\n\n.title {\n    position: absolute;\n    top: 0;\n    right: 0;\n    left: 0;\n    z-index: 2;\n    overflow: hidden;\n    padding: 9px 116px 27px 42px;\n    background: linear-gradient(to bottom, rgba(0, 0, 0, .72), transparent);\n    font-size: 13px;\n    font-weight: 600;\n    pointer-events: none;\n    text-overflow: ellipsis;\n    white-space: nowrap;\n}\n\n.drag-handle {\n    position: absolute;\n    top: 6px;\n    left: 7px;\n    z-index: 5;\n    display: grid;\n    width: 27px;\n    height: 28px;\n    padding: 0;\n    border: 0;\n    place-items: center;\n    color: rgba(255, 255, 255, .78);\n    background: transparent;\n    font-size: 18px;\n    line-height: 1;\n    cursor: grab;\n}\n\n.drag-handle:active {\n    cursor: grabbing;\n}\n\n.tile.dragging {\n    opacity: .42;\n}\n\n.tile.drop-before {\n    box-shadow: inset 3px 0 #52b54b;\n}\n\n.tile.drop-after {\n    box-shadow: inset -3px 0 #52b54b;\n}\n\n#grid[data-layout=\"column\"] .tile.drop-before {\n    box-shadow: inset 0 3px #52b54b;\n}\n\n#grid[data-layout=\"column\"] .tile.drop-after {\n    box-shadow: inset 0 -3px #52b54b;\n}\n\n.close {\n    position: absolute;\n    top: 6px;\n    right: 6px;\n    z-index: 5;\n    width: 30px;\n    height: 30px;\n    padding: 0;\n    border: 0;\n    border-radius: 50%;\n    color: #fff;\n    background: rgba(0, 0, 0, .68);\n    font-size: 20px;\n    line-height: 30px;\n    cursor: pointer;\n}\n\n.close:hover {\n    background: #c62828;\n}\n\n.status {\n    position: absolute;\n    inset: 0;\n    z-index: 3;\n    display: flex;\n    align-items: center;\n    justify-content: center;\n    padding: 20px;\n    color: #fff;\n    background: rgba(0, 0, 0, .62);\n    font-size: 14px;\n    text-align: center;\n    cursor: pointer;\n}\n\n.status[hidden] {\n    display: none;\n}\n\n.controls {\n    position: absolute;\n    right: 0;\n    bottom: 0;\n    left: 0;\n    z-index: 4;\n    display: grid;\n    grid-template-areas:\n        \"segments\"\n        \"seek\"\n        \"transport\";\n    grid-template-rows: auto 18px 30px;\n    gap: 5px;\n    padding: 30px 10px 8px;\n    background: linear-gradient(to bottom, transparent, rgba(0, 0, 0, .9));\n}\n\n.segments {\n    grid-area: segments;\n    display: flex;\n    min-width: 0;\n    justify-content: center;\n}\n\n.segments {\n    position: relative;\n}\n\n.segments::before {\n    position: absolute;\n    top: 50%;\n    left: max(7px, calc(50% - 174px));\n    z-index: 1;\n    color: #75cc6f;\n    content: \"↻\";\n    font-size: 14px;\n    pointer-events: none;\n    transform: translateY(-52%);\n}\n\n.segments::after {\n    position: absolute;\n    top: 50%;\n    right: max(8px, calc(50% - 174px));\n    border-top: 5px solid rgba(255, 255, 255, .72);\n    border-right: 4px solid transparent;\n    border-left: 4px solid transparent;\n    content: \"\";\n    pointer-events: none;\n    transform: translateY(-30%);\n}\n\n.segments select {\n    appearance: none;\n    width: min(100%, 360px);\n    min-width: 0;\n    height: 29px;\n    padding: 0 29px 0 29px;\n    border: 1px solid rgba(255, 255, 255, .18);\n    border-radius: 999px;\n    color: rgba(255, 255, 255, .94);\n    background: linear-gradient(180deg, rgba(40, 40, 40, .9), rgba(17, 17, 17, .9));\n    box-shadow: inset 0 1px rgba(255, 255, 255, .06), 0 2px 8px rgba(0, 0, 0, .2);\n    font: 12px system-ui, sans-serif;\n    cursor: pointer;\n}\n\n.segments select:hover,\n.segments select:focus {\n    border-color: rgba(117, 204, 111, .58);\n    outline: none;\n}\n\n.segments select option {\n    color: #171717;\n    background: #f4f4f4;\n}\n\n.segments select option:checked {\n    color: #fff;\n    background: #397f35;\n}\n\n.segments select option:disabled {\n    color: #666;\n    background: #e7e7e7;\n}\n\n.segments select:disabled {\n    color: rgba(255, 255, 255, .5);\n    cursor: default;\n    opacity: .72;\n}\n\n.seek {\n    position: relative;\n    grid-area: seek;\n    height: 18px;\n}\n\n.seek > input {\n    width: 100%;\n    height: 18px;\n    margin: 0;\n    accent-color: #52b54b;\n    cursor: pointer;\n}\n\n.preview {\n    position: absolute;\n    bottom: 58px;\n    width: var(--preview-width);\n    min-height: 34px;\n    overflow: hidden;\n    border-radius: 6px;\n    color: #fff;\n    background: #111;\n    box-shadow: 0 4px 16px rgba(0, 0, 0, .68);\n    pointer-events: none;\n    transform: translateX(-50%);\n}\n\n.preview.no-image {\n    min-height: 0;\n    border: 1px solid rgba(255, 255, 255, .2);\n    border-radius: 999px;\n    background: rgba(12, 12, 12, .94);\n    box-shadow: 0 3px 12px rgba(0, 0, 0, .52);\n}\n\n.preview[hidden],\n.preview-image[hidden] {\n    display: none;\n}\n\n.preview-image {\n    width: 100%;\n    aspect-ratio: 16 / 9;\n    background: #000 center / contain no-repeat;\n}\n\n.preview-text {\n    overflow: hidden;\n    padding: 5px 8px;\n    font-size: 12px;\n    text-align: center;\n    text-overflow: ellipsis;\n    white-space: nowrap;\n}\n\n.preview.no-image .preview-text {\n    padding: 6px 11px;\n    color: rgba(255, 255, 255, .94);\n    font-size: 11px;\n    font-variant-numeric: tabular-nums;\n    letter-spacing: .02em;\n}\n\n.transport {\n    grid-area: transport;\n    display: flex;\n    min-width: 0;\n    height: 30px;\n    align-items: center;\n    gap: 8px;\n}\n\n.play {\n    flex: none;\n    width: 34px;\n    height: 30px;\n    padding: 0;\n    border: 0;\n    border-radius: 5px;\n    color: #fff;\n    background: rgba(255, 255, 255, .15);\n    font-size: 16px;\n    cursor: pointer;\n}\n\n.mute {\n    display: grid;\n    flex: none;\n    place-items: center;\n    height: 30px;\n    padding: 0 3px;\n    border: 0;\n    border-radius: 5px;\n    color: #fff;\n    background: transparent;\n    cursor: pointer;\n}\n\n.mute:hover { background: #ffffff26; }\n\n.volume {\n    display: flex;\n    width: min(34%, 150px);\n    min-width: 0;\n    align-items: center;\n}\n\n.volume input {\n    width: 100%;\n    min-width: 0;\n    accent-color: #52b54b;\n}\n\n.time {\n    margin-left: auto;\n    font-size: 11px;\n    white-space: nowrap;\n}\n\n.title,\n.close,\n.status,\n.controls {\n    transition: opacity .18s ease;\n}\n\n.controls-hidden .title,\n.controls-hidden .close,\n.controls-hidden .drag-handle,\n.controls-hidden #windowTools,\n.controls-hidden .status[data-phase=\"clip-cache\"],\n.controls-hidden .status[data-phase=\"memory-ready\"],\n.controls-hidden .controls {\n    opacity: 0;\n    pointer-events: none;\n}\n\n#stage:not(.toolbar-away) #windowTools:has(:focus-visible) {\n    opacity: 1;\n    pointer-events: auto;\n}\n\n#toast {\n    position: fixed;\n    right: 18px;\n    bottom: 18px;\n    z-index: 20;\n    max-width: min(390px, calc(100vw - 36px));\n    padding: 10px 13px;\n    border: 1px solid rgba(255, 255, 255, .16);\n    border-radius: 7px;\n    color: #fff;\n    background: rgba(20, 20, 20, .95);\n    box-shadow: 0 7px 24px rgba(0, 0, 0, .45);\n    font-size: 13px;\n    opacity: 0;\n    pointer-events: none;\n    transform: translateY(7px);\n    transition: opacity .18s ease, transform .18s ease;\n}\n\n#toast.visible {\n    opacity: 1;\n    transform: translateY(0);\n}\n\n@container (max-height: 260px) and (min-width: 380px) {\n    .controls {\n        grid-template-areas: \"seek seek\" \"segments transport\";\n        grid-template-columns: minmax(130px, .8fr) minmax(210px, 1.2fr);\n        grid-template-rows: 18px 30px;\n    }\n\n    .segments select {\n        width: 100%;\n    }\n\n    .preview {\n        bottom: 24px;\n    }\n}\n\n@container (max-width: 379px) {\n    .controls { grid-template-columns: minmax(0, 1fr); padding-inline: 6px; }\n    .transport { gap: 4px; }\n    .time { font-size: 10px; }\n}\n\n/* Keep the second touch on the picture, even over the transport controls. */\n.tile.touching-video :is(.controls, .close, .drag-handle),\n#stage:has(.tile.touching-video) #windowTools,\n.status:is([data-phase=\"clip-cache\"], [data-phase=\"memory-ready\"]) {\n    pointer-events: none;\n}\n\n/* Mobile controls are shared by the server, userscript and extension. */\n.touch-player .volume[hidden] { display: none; }\n.touch-player .mute svg { width: 21px; height: 21px; }\n.touch-player .controls { pointer-events: none; }\n.touch-player:not(.controls-hidden) .tile:not(.touching-video) .controls :is(button, input, select:enabled) { pointer-events: auto; }\n.touch-player button { -webkit-tap-highlight-color: transparent; }\nbody:not([data-multi-window=\"web\"]) .touch-player #windowTools { top: 4px; right: 48px; }\n.touch-player #windowTools button { width: 38px; height: 38px; }\n.touch-player #windowTools .layout-control { height: 38px; font-size: 13px; }\n.touch-player #layoutMode { height: 36px; }\n.touch-player #toast { bottom: 80px; }\n:where(.touch-player) .drag-handle, :where(.touch-player) .close { top: 4px; height: 38px; width: 38px; touch-action: none; user-select: none; -webkit-user-select: none; }\n:where(.touch-player) .drag-handle { left: 0; }\n:where(.touch-player) .close { right: 4px; }\n:where(.touch-player) .title { padding: 12px 47px 24px 37px; }\n:where(.touch-player) .status { padding: 20px 8px; background: #05080ba8; }\n:where(.touch-player) .status[data-phase=\"tap-to-play\"] { z-index: 4; inset: 42px 0 38px; }\n:where(.touch-player) .controls {\n    grid-template-areas: \"segments\" \"seek\" \"transport\";\n    grid-template-columns: minmax(0,1fr);\n    grid-template-rows: 34px 22px 36px;\n    gap: 3px;\n    padding: 20px 10px 7px;\n}\n:where(.touch-player) .segments select { height: 34px; }\n:where(.touch-player) .segments:has(select:disabled) { visibility: hidden; }\n:where(.touch-player) .seek, :where(.touch-player) .seek input { height: 22px; }\n:where(.touch-player) .seek input, :where(.touch-player) .volume input { touch-action: none; }\n:where(.touch-player) .transport { height: 36px; gap: 6px; }\n:where(.touch-player) .play, :where(.touch-player) .mute {\n    display: grid;\n    place-items: center;\n    flex: 0 0 36px;\n    padding: 0;\n    height: 36px;\n    border-radius: 50%;\n    background: #252a2ecc;\n}\n:where(.touch-player) .mute[aria-pressed=false] { color: var(--accent, #9aeacb); }\n:where(.touch-player) .time { font-size: 12px; font-variant-numeric: tabular-nums; }\n:where(.touch-player) .preview { bottom: 28px; }\n@container (max-width: 320px) {\n    :where(.touch-player) .volume { display: none; }\n    :where(.touch-player) .time { font-size: 10px; }\n    :where(.touch-player) .controls { padding-inline: 5px; }\n    :where(.touch-player) .transport { gap: 2px; }\n    :where(.touch-player) .title { font-size: 12px; }\n    :where(.touch-player) .tile:nth-child(n) .title { top: 42px; padding: 2px 8px 14px; }\n}\n@container (max-width: 200px) {\n    :where(.touch-player) .time { white-space: normal; text-align: right; max-width: 66px; line-height: 1.2; }\n    :where(.touch-player) .segments select { padding: 0 22px; }\n}\n@container (max-height: 220px) {\n    :where(.touch-player) .controls { padding: 0 6px 4px; gap: 0; }\n    :where(.touch-player) .segments { width: min(66%, 260px); justify-self: center; }\n    :where(.touch-player) .segments select { padding-inline: 22px; }\n    :where(.touch-player) .status { font-size: 12px; }\n    :where(.touch-player) .status[data-phase=\"tap-to-play\"] { top: 42px; bottom: 60px; }\n    :where(.touch-player) .preview { max-width: 110px; }\n}\n@container (max-height: 220px) and (min-width: 300px) {\n    :where(.touch-player) .controls { grid-template-areas: \"seek seek\" \"segments transport\"; grid-template-rows: 22px 36px; grid-template-columns: minmax(78px,.85fr) 1.3fr; column-gap: 5px; }\n    :where(.touch-player) .segments { width: 100%; }\n    :where(.touch-player) .segments:has(select:disabled) + .seek + .transport { grid-column: 1 / -1; }\n    :where(.touch-player) .volume { display: none; }\n    :where(.touch-player) .time { font-size: 10px; white-space: normal; text-align: right; }\n}\n\n/* Keep the editor in the same tile as its trigger, outside the video transform.\n   The transparent part of the layer must pass gestures through to the video. */\n#stage .tile .embyPortraitFitTools {\n    position: absolute;\n    inset: 0;\n    z-index: 9;\n    pointer-events: none;\n}\n#stage .embyPortraitFitToggle {\n    position: absolute;\n    top: 44px;\n    right: 8px;\n    pointer-events: auto;\n}\n#stage .embyPortraitFitPanel {\n    position: absolute;\n    top: 82px;\n    right: 8px;\n    max-width: calc(100% - 16px);\n    max-height: calc(100% - 90px);\n    overscroll-behavior: contain;\n    pointer-events: auto;\n}\n#stage .embyPortraitFitTools.touching-video .embyPortraitFitToggle { pointer-events: none; }\n#stage.touch-player .embyPortraitFitTools {\n    color: white;\n    font: 14px/1.4 system-ui, sans-serif;\n}\n#stage.touch-player .embyPortraitFitTools button {\n    min-height: 36px;\n    background: #29323b;\n    border: 1px solid #ffffff1c;\n    border-radius: 9px;\n    color: #f3f6f8;\n    padding: 6px 9px;\n}\n#stage.touch-player .embyPortraitFitTools button[aria-pressed=\"true\"] {\n    background: #19483d;\n    color: var(--accent, #9aeacb);\n    border-color: #9aeacb66;\n}\n#stage.touch-player .embyPortraitFitTools .embyPortraitFitToggle {\n    top: 4px;\n    right: auto;\n    left: 39px;\n    display: flex;\n    align-items: center;\n    justify-content: center;\n    gap: 6px;\n    height: 38px;\n    padding: 0;\n    width: 38px;\n    border-radius: 50%;\n    background-color: #0b0e12ba;\n    font-size: 0;\n}\n#stage.touch-player .embyPortraitFitToggle::before {\n    content: \"\";\n    width: 20px;\n    height: 20px;\n    background: currentColor;\n    --lens: url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-linecap='round' stroke-width='2'%3E%3Ccircle cx='10' cy='10' r='7.3'/%3E%3Cpath d='M15.5 15.5 21 21M10 7v6M7 10h6'/%3E%3C/svg%3E\");\n    -webkit-mask: var(--lens) center/contain no-repeat;\n    mask: var(--lens) center/contain no-repeat;\n}\n#stage.touch-player .tile .title { padding-left: 84px; }\n@container (max-width: 320px) {\n    #stage.touch-player .tile .title { padding: 8px 48px 12px 8px; }\n    #stage.touch-player .embyPortraitFitTools .embyPortraitFitToggle {\n        top: 42px;\n        right: 6px;\n        left: auto;\n    }\n}\n#stage.touch-player .embyPortraitFitPanel {\n    top: 46px;\n    left: 8px;\n    right: auto;\n    width: 340px;\n    max-height: calc(100% - 54px);\n    padding: 14px;\n    background: #11181ff5;\n    border-radius: 16px;\n    border: 1px solid #ffffff29;\n}\n#stage.touch-player .embyPortraitFitHeading { font-size: 16px; line-height: 36px; margin-bottom: 8px; }\n#stage.touch-player .embyPortraitFitClose { width: 36px; font-size: 22px; border-radius: 50%; }\n#stage.touch-player .embyPortraitFitModes button, #stage.touch-player .embyPortraitFitPresets button { flex: 1; }\n#stage.touch-player .embyPortraitFitPresets button { padding-inline: 2px; white-space: nowrap; font-size: 13px; }\n#stage.touch-player .embyPortraitFitPanel label { display: grid; grid-template-columns: minmax(0, 1fr); color: #c4d3dc; }\n#stage.touch-player .embyPortraitFitPanel input[type=\"range\"] { height: 26px; margin: 1px 0; accent-color: var(--accent, #9aeacb); }\n#stage.touch-player .embyPortraitFitHint { color: #c4d3dc; margin-top: 10px; }\n@container (max-height: 260px) {\n    #stage .embyPortraitFitPanel, #stage.touch-player .embyPortraitFitPanel {\n        top: 40px;\n        max-height: calc(100% - 46px);\n        padding: 8px;\n        display: flex;\n        flex-direction: column;\n    }\n    #stage .embyPortraitFitPanel > * { flex: none; }\n    #stage .embyPortraitFitHeading { order: -2; margin-bottom: 0; }\n    #stage .embyPortraitFitPanel label:first-of-type { order: -1; }\n}\n/* A manual four-row layout can leave less than 100 px per pane. Keep\n   the scale and close button on the first line; the rest can scroll. */\n@container (max-height: 170px) and (min-width: 260px) {\n    #stage .embyPortraitFitPanel, #stage.touch-player .embyPortraitFitPanel { padding: 4px 8px; }\n    #stage.touch-player .embyPortraitFitPanel { top: 4px; max-height: calc(100% - 8px); }\n    #stage .embyPortraitFitPanel .embyPortraitFitHeading { font-size: 0; height: 0; margin: 0; }\n    #stage .embyPortraitFitPanel .embyPortraitFitClose {\n        position: absolute;\n        top: 4px;\n        right: 5px;\n        font-size: 18px;\n        line-height: 1;\n    }\n    #stage .embyPortraitFitPanel label:first-of-type {\n        display: grid;\n        grid-template-columns: auto minmax(0, 1fr);\n        align-items: center;\n        gap: 6px;\n        margin: 0 40px 8px 0;\n        font-size: 12px;\n    }\n}\n@container (max-height: 122px) and (min-width: 480px) {\n    #stage:not(.touch-player) .embyPortraitFitToggle,\n    #stage:not(.touch-player) .embyPortraitFitPanel { top: 4px; left: 40px; right: auto; max-height: calc(100% - 8px); }\n    #stage:not(.touch-player) .title { padding-left: 120px; }\n    #stage .controls {\n        grid-template-areas: \"segments seek transport\";\n        grid-template-columns: minmax(0, .8fr) minmax(0, 1fr) minmax(200px, 1fr);\n        grid-template-rows: 36px;\n        align-items: center;\n        gap: 5px;\n        padding: 0 6px 2px;\n    }\n    #stage .segments:has(select:disabled) { display: none; }\n    #stage .segments:has(select:disabled) + .seek { grid-column: 1 / 3; }\n    #stage .transport { grid-column: 3; gap: 4px; }\n}\n#stage .is-editing .embyPortraitFitPanel { width: auto; padding: 6px; }\n#stage .is-editing .embyPortraitFitPanel > :not(.embyPortraitFitDrag) { display: none; }\n#stage .is-editing .embyPortraitFitDrag { width: auto; }\n@media (pointer: coarse) {\n    #stage.touch-player .embyPortraitFitHint { display: none; }\n}\n\n/* Windowed and fullscreen controls overlay the picture. Only the controls need the safe\n   inset. Showing and hiding them must never resize a video or change its crop. */\n#stage.toolbar-away #windowTools {\n    opacity: 0;\n    pointer-events: none;\n}\n\n#stage.has-layout-control #windowTools {\n    top: calc(4px + env(safe-area-inset-top));\n    right: calc(48px + env(safe-area-inset-right));\n}\n\n#stage #grid .tile:first-child,\n#stage #grid[data-layout=\"grid\"] .tile:nth-child(2) {\n    --top-inset: env(safe-area-inset-top);\n    --stacked-inset: calc(46px + env(safe-area-inset-top));\n}\n\n#stage .tile :is(.title, .drag-handle, .close, .embyPortraitFitToggle) {\n    translate: 0 var(--top-inset, 0px);\n}\n\n/* Keep the top-right title clear of the floating layout and window buttons. */\n@container (min-width: 440px) {\n    #stage.has-layout-control:not(.toolbar-away) #grid[data-layout=\"column\"] .tile:first-child .title,\n    #stage.has-layout-control:not(.toolbar-away) #grid[data-layout=\"grid\"] .tile:nth-child(2) .title {\n        padding-right: 312px;\n    }\n}\n\n/* On small panes the top row needs two lines of buttons. Move the per-video\n   buttons, never the grid, and keep their hit targets stationary. */\n@container (width < 440px) {\n    #stage.has-layout-control .tile :is(.title, .drag-handle, .close, .embyPortraitFitToggle) {\n        translate: 0 var(--stacked-inset, 0px);\n    }\n    #stage.has-layout-control .tile .embyPortraitFitTools .embyPortraitFitToggle {\n        top: 4px;\n        left: 39px;\n        right: auto;\n    }\n    #stage.has-layout-control .tile .title {\n        top: 0;\n        padding: 10px 46px 16px 84px;\n    }\n    #stage.has-layout-control:not(.touch-player) .tile .title {\n        padding-left: 120px;\n    }\n}\n\n@media (width < 440px) {\n    #stage.has-layout-control #windowTools {\n        right: 50%;\n        translate: 50% 0;\n        width: max-content;\n        max-width: calc(100% - 12px);\n    }\n    #stage #layoutControl { min-width: 0; }\n}\n";
const OPTIONS_HTML = "<!doctype html>\n<html lang=\"zh-CN\">\n<head>\n    <meta charset=\"utf-8\">\n    <meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n    <title>Emby 多画面设置</title>\n    <link rel=\"stylesheet\" href=\"options.css\">\n</head>\n<body>\n    <main>\n        <header>\n            <div class=\"mark\">▦</div>\n            <div>\n                <h1>Emby 多画面设置</h1>\n                <p>设置会自动应用到已打开的多画面窗口。</p>\n            </div>\n        </header>\n\n        <section>\n            <h2>适配的网址</h2>\n            <p class=\"explain site-help\">\n                只有列表中的 HTTP/HTTPS 地址会加载 Emby 多画面功能。省略端口表示允许该主机的任意端口。\n            </p>\n            <div class=\"site-editor\">\n                <input id=\"siteInput\" type=\"text\"\n                    placeholder=\"例如：http://192.168.8.8:8096\"\n                    aria-label=\"Emby 服务器网址\">\n                <button id=\"addSite\" type=\"button\">添加网址</button>\n            </div>\n            <div id=\"siteError\" role=\"alert\"></div>\n            <ul id=\"siteList\" aria-label=\"已适配的网址\"></ul>\n            <p class=\"site-note\">支持示例：<code>https://emby.example.com</code>、<code>https://*.example.com</code>。修改后请刷新 Emby 页面。</p>\n        </section>\n\n        <section>\n            <label class=\"mute-setting\">\n                新画面默认静音\n                <input id=\"defaultMuted\" type=\"checkbox\" aria-describedby=\"muteNote\">\n            </label>\n            <p class=\"site-note\" id=\"muteNote\">仅影响之后加入的视频。关闭静音后，如果浏览器限制有声自动播放，点击画面即可开始播放。</p>\n        </section>\n\n        <section>\n            <div class=\"setting-head\">\n                <label for=\"previewWidth\">进度预览窗口宽度</label>\n                <output id=\"previewWidthValue\" for=\"previewWidth\">280 px</output>\n            </div>\n            <input id=\"previewWidth\" type=\"range\" min=\"180\" max=\"520\" step=\"10\" value=\"280\">\n            <div class=\"scale\"><span>180 px</span><span>520 px</span></div>\n            <div id=\"previewSample\">\n                <div class=\"sample-image\">预览画面</div>\n                <div class=\"sample-time\">章节名称 · 12:34</div>\n            </div>\n        </section>\n\n        <section>\n            <div class=\"setting-head\">\n                <label for=\"controlsIdleSeconds\">控件自动隐藏延迟</label>\n                <output id=\"controlsIdleSecondsValue\"\n                    for=\"controlsIdleSeconds\">2.5 秒</output>\n            </div>\n            <input id=\"controlsIdleSeconds\" type=\"range\"\n                min=\"0.5\" max=\"30\" step=\"0.5\" value=\"2.5\">\n            <div class=\"scale\"><span>0.5 秒</span><span>30 秒</span></div>\n            <p class=\"site-note\">\n                鼠标、键盘停止操作后，标题、播放控件和缓存进度提示会在设定时间后一起隐藏。\n            </p>\n        </section>\n\n        <section>\n            <h2>循环片段缓存</h2>\n            <p class=\"explain cache-help\" id=\"cacheNote\">\n                选中循环片段后优先读取原片，缓存完成后从内存循环。无法读取原片时尝试缓存 HLS 分片。两种方式均不可用时，播放一遍后暂停。\n            </p>\n            <div class=\"cache-setting\">\n                <label for=\"mediaCacheMode\">片段缓存方式</label>\n                <select id=\"mediaCacheMode\" aria-describedby=\"cacheNote\">\n                    <option value=\"memory\">每路内存缓存</option>\n                    <option value=\"off\">关闭缓存，在线循环</option>\n                </select>\n            </div>\n            <div id=\"cacheLimitRow\">\n                <div class=\"setting-head\">\n                    <label for=\"mediaCacheLimitMb\">每路最大缓存</label>\n                    <output id=\"mediaCacheLimitValue\" for=\"mediaCacheLimitMb\">4 GB</output>\n                </div>\n                <input id=\"mediaCacheLimitMb\" type=\"range\"\n                    min=\"256\" max=\"16384\" step=\"256\" value=\"4096\">\n                <div class=\"scale\"><span>256 MB</span><span>16 GB</span></div>\n            </div>\n            <p class=\"site-note\">\n                容量上限按画面分别计算。关闭画面会释放该路缓存。关闭片段缓存后仍可在线循环，播放时会继续读取服务器。\n            </p>\n        </section>\n\n        <section>\n            <h2>多画面窗口</h2>\n            <p class=\"explain\">窗口大小会在拖动后自动记忆。重置后，下次新建窗口使用 1100 × 720。</p>\n            <button id=\"resetWindow\" type=\"button\">恢复默认窗口大小</button>\n        </section>\n\n        <div id=\"saved\" role=\"status\">设置已保存</div>\n    </main>\n    <script src=\"options.js\"></script>\n</body>\n</html>\n";
const OPTIONS_CSS = ":root {\n    color-scheme: dark;\n    background: #111;\n}\n\n* {\n    box-sizing: border-box;\n}\n\nbody {\n    margin: 0;\n    color: #eee;\n    background: #111;\n    font-family: system-ui, -apple-system, \"Segoe UI\", sans-serif;\n}\n\nmain {\n    width: min(720px, calc(100vw - 32px));\n    margin: 36px auto;\n}\n\nheader {\n    display: flex;\n    align-items: center;\n    gap: 16px;\n    margin-bottom: 26px;\n}\n\n.mark {\n    color: #52b54b;\n    font-size: 44px;\n}\n\nh1,\nh2,\np {\n    margin: 0;\n}\n\nh1 {\n    font-size: 25px;\n}\n\nh2 {\n    margin-bottom: 9px;\n    font-size: 17px;\n}\n\nheader p,\n.explain {\n    margin-top: 5px;\n    color: #aaa;\n    font-size: 13px;\n}\n\nsection {\n    margin-bottom: 18px;\n    padding: 20px;\n    border: 1px solid #333;\n    border-radius: 10px;\n    background: #1a1a1a;\n}\n\n.site-help {\n    margin-bottom: 13px;\n}\n\n.site-editor {\n    display: flex;\n    align-items: stretch;\n    gap: 8px;\n}\n\n.site-editor input {\n    min-width: 0;\n    flex: 1;\n    padding: 9px 11px;\n    border: 1px solid #444;\n    border-radius: 6px;\n    color: #fff;\n    background: #111;\n    font: 13px system-ui, sans-serif;\n}\n\n.site-editor input:focus {\n    border-color: #62ba5d;\n    outline: none;\n    box-shadow: 0 0 0 2px rgba(82, 181, 75, .18);\n}\n\n.site-editor button {\n    margin-top: 0;\n}\n\n#siteError {\n    min-height: 19px;\n    padding-top: 5px;\n    color: #ff8b8b;\n    font-size: 12px;\n}\n\n#siteList {\n    display: grid;\n    gap: 7px;\n    margin: 5px 0 0;\n    padding: 0;\n    list-style: none;\n}\n\n#siteList li {\n    display: flex;\n    min-width: 0;\n    align-items: center;\n    gap: 10px;\n    padding: 8px 9px 8px 11px;\n    border: 1px solid #333;\n    border-radius: 7px;\n    background: #141414;\n}\n\n#siteList code {\n    overflow: hidden;\n    flex: 1;\n    color: #d7d7d7;\n    font-size: 12px;\n    text-overflow: ellipsis;\n    white-space: nowrap;\n}\n\n#siteList button {\n    margin: 0;\n    padding: 4px 9px;\n    border-color: #493838;\n    color: #ffb0b0;\n    font-size: 12px;\n}\n\n.site-note {\n    margin-top: 11px;\n    color: #888;\n    font-size: 12px;\n}\n\n.site-note code {\n    color: #aaa;\n}\n\n.cache-help {\n    margin-bottom: 15px;\n}\n\n.cache-setting {\n    display: flex;\n    align-items: center;\n    justify-content: space-between;\n    gap: 16px;\n    margin-bottom: 18px;\n}\n\n.cache-setting label {\n    font-weight: 600;\n}\n\n.cache-setting select {\n    min-width: 180px;\n    padding: 8px 30px 8px 10px;\n    border: 1px solid #444;\n    border-radius: 6px;\n    color: #eee;\n    background: #222;\n}\n\n#cacheLimitRow.is-disabled,\n.cache-setting select:disabled {\n    opacity: .42;\n}\n\n@media (max-width: 480px) {\n    main { margin-block: 20px; }\n    section { padding: 16px; }\n    .cache-setting { align-items: stretch; flex-direction: column; gap: 6px; }\n    .cache-setting select { min-width: 0; width: 100%; min-height: 42px; }\n    .site-note { overflow-wrap: anywhere; }\n    #saved { max-width: calc(100vw - 44px); }\n}\n\n#mediaCacheLimitMb {\n    width: 100%;\n    accent-color: #52b54b;\n}\n\n.mute-setting {\n    display: flex;\n    align-items: center;\n    justify-content: space-between;\n    font-weight: 600;\n    cursor: pointer;\n}\n\n#defaultMuted {\n    width: 20px;\n    height: 20px;\n    margin: 0;\n    accent-color: #52b54b;\n    cursor: pointer;\n}\n\n.setting-head {\n    display: flex;\n    justify-content: space-between;\n    margin-bottom: 14px;\n}\n\n.setting-head label {\n    font-weight: 600;\n}\n\noutput {\n    color: #75cc6f;\n    font-variant-numeric: tabular-nums;\n}\n\n#previewWidth,\n#controlsIdleSeconds {\n    width: 100%;\n    accent-color: #52b54b;\n}\n\n.scale {\n    display: flex;\n    justify-content: space-between;\n    color: #888;\n    font-size: 11px;\n}\n\n#previewSample {\n    width: 280px;\n    max-width: 100%;\n    margin: 22px auto 0;\n    overflow: hidden;\n    border-radius: 7px;\n    background: #0b0b0b;\n    box-shadow: 0 5px 20px rgba(0, 0, 0, .45);\n}\n\n.sample-image {\n    display: flex;\n    aspect-ratio: 16 / 9;\n    align-items: center;\n    justify-content: center;\n    color: #777;\n    background: linear-gradient(135deg, #151515, #292929);\n}\n\n.sample-time {\n    padding: 6px 8px;\n    font-size: 12px;\n    text-align: center;\n}\n\nbutton {\n    margin-top: 15px;\n    padding: 8px 14px;\n    border: 1px solid #4a4a4a;\n    border-radius: 6px;\n    color: #fff;\n    background: #2a2a2a;\n    cursor: pointer;\n}\n\nbutton:hover {\n    background: #343434;\n}\n\n#saved {\n    position: fixed;\n    right: 22px;\n    bottom: 20px;\n    padding: 9px 12px;\n    border-radius: 6px;\n    color: #fff;\n    background: #2d7d2a;\n    opacity: 0;\n    transform: translateY(7px);\n    transition: opacity .18s ease, transform .18s ease;\n}\n\n#saved.visible {\n    opacity: 1;\n    transform: translateY(0);\n}\n";
const ENTRY_CSS = "#emby-multiwindow-toast {\n    position: fixed;\n    right: max(22px, env(safe-area-inset-right));\n    bottom: max(22px, env(safe-area-inset-bottom));\n    z-index: 2147483647;\n    max-width: min(380px, calc(100vw - 44px));\n    padding: 11px 14px;\n    border: 1px solid rgba(255, 255, 255, .16);\n    border-radius: 8px;\n    color: #fff;\n    background: rgba(16, 16, 16, .96);\n    box-shadow: 0 8px 30px rgba(0, 0, 0, .42);\n    font: 14px/1.45 system-ui, -apple-system, \"Segoe UI\", sans-serif;\n    opacity: 0;\n    pointer-events: none;\n    transform: translateY(8px);\n    transition: opacity .18s ease, transform .18s ease;\n}\n\n#emby-multiwindow-toast.is-visible {\n    opacity: 1;\n    transform: translateY(0);\n}\n\n.emby-multiwindow-detail-button {\n    display: inline-flex;\n    align-items: center;\n    gap: .5em;\n}\n\n.emby-multiwindow-icon {\n    color: #52b54b;\n    font-size: 1.15em;\n}\n\n#emby-multiwindow-launcher {\n    position: fixed;\n    right: max(22px, env(safe-area-inset-right));\n    bottom: max(22px, env(safe-area-inset-bottom));\n    z-index: 2147483646;\n    display: inline-flex;\n    min-height: 42px;\n    align-items: center;\n    gap: 8px;\n    padding: 0 16px;\n    border: 1px solid rgba(255, 255, 255, .2);\n    border-radius: 999px;\n    color: #fff;\n    background: rgba(18, 18, 18, .92);\n    box-shadow: 0 6px 24px rgba(0, 0, 0, .35);\n    font: 600 14px/1 system-ui, -apple-system, \"Segoe UI\", sans-serif;\n    cursor: pointer;\n    transition: background .16s ease, opacity .16s ease, transform .16s ease;\n}\n\n#emby-multiwindow-launcher[hidden] {\n    display: none;\n}\n\n#emby-multiwindow-launcher:hover {\n    background: rgba(35, 35, 35, .98);\n    transform: translateY(-1px);\n}\n\n#emby-multiwindow-launcher:disabled,\n.emby-multiwindow-detail-button:disabled {\n    cursor: wait;\n    opacity: .62;\n}\n";
const Hls = globalThis.Hls || unsafeWindow.Hls;
function runPortraitFit() {
(function () {
    'use strict';

    if (window.EmbyPortraitFit && typeof window.EmbyPortraitFit.attach === 'function') {
        if (window.EmbyPortraitFit.version === '2.2.2') {
            window.EmbyPortraitFit.attach(document);
            return;
        }
        if (typeof window.EmbyPortraitFit.detach === 'function') window.EmbyPortraitFit.detach(document);
    }

    var storageKey = 'embyPortraitFit.v1';
    var documents = new WeakMap();
    var controllers = new WeakMap();
    var contextList = [];
    var styleId = 'embyPortraitFitStyle';
    var properties = ['object-fit', 'object-position', 'transform', 'transform-origin', 'cursor', 'touch-action', 'width', 'height', 'max-width', 'max-height'];
    var hostStyles = new WeakMap();

    function clamp(value) {
        value = Number(value);
        return isFinite(value) ? Math.max(0, Math.min(100, value)) : 50;
    }

    function zoomValue(value) {
        value = Number(value);
        return isFinite(value) ? Math.max(1, Math.min(5, value)) : 1;
    }

    function geometry(videoWidth, videoHeight, width, height, x, y, zoom, mode) {
        var eligible = videoWidth > 0 && videoHeight > 0 && width > 0 && height > 0;
        if (!eligible) return { eligible: false, overflow: 0, overflowX: 0, overflowY: 0, sourceLeft: 0, sourceTop: 0, sourceWidth: 0, sourceHeight: 0 };
        var base = mode === 'contain' ? Math.min(width / videoWidth, height / videoHeight) : Math.max(width / videoWidth, height / videoHeight);
        var scale = base * zoomValue(zoom == null ? 1 : zoom);
        var renderedWidth = videoWidth * scale, renderedHeight = videoHeight * scale;
        var overflowX = Math.max(0, renderedWidth - width), overflowY = Math.max(0, renderedHeight - height);
        if (overflowX < .01) overflowX = 0;
        if (overflowY < .01) overflowY = 0;
        var effectiveX = overflowX ? clamp(x) : 50, effectiveY = overflowY ? clamp(y) : 50;
        return { eligible: true, scale: scale, overflow: overflowX, overflowX: overflowX, overflowY: overflowY,
            x: effectiveX, y: effectiveY, sourceLeft: overflowX * effectiveX / 100 / scale,
            sourceTop: overflowY * effectiveY / 100 / scale,
            sourceWidth: Math.min(videoWidth, width / scale), sourceHeight: Math.min(videoHeight, height / scale) };
    }

    function text(element, value) { if (element.textContent !== value) element.textContent = value; }
    function hidden(element, value) { if (element.hidden !== value) element.hidden = value; }
    function listen(target, type, callback, options, cleanup) {
        target.addEventListener(type, callback, options);
        cleanup.push(function () { target.removeEventListener(type, callback, options); });
    }

    function preferences(doc) {
        try {
            var value = JSON.parse(doc.defaultView.localStorage.getItem(storageKey));
            return { mode: value && value.mode === 'cover' ? 'cover' : 'contain',
                x: clamp(value && value.x != null ? value.x : 50), y: clamp(value && value.y != null ? value.y : 50),
                zoom: zoomValue(value && value.zoom != null ? value.zoom : 1) };
        } catch (error) { return { mode: 'contain', x: 50, y: 50, zoom: 1 }; }
    }

    function save(controller) {
        // A touch gesture is local to this pane. Do not carry it to the next
        // video or write to the native Emby player's preferences on every move.
        if (controller.localView) return;
        try {
            controller.doc.defaultView.localStorage.setItem(storageKey,
                JSON.stringify({ mode: controller.mode, x: controller.x, y: controller.y, zoom: controller.zoom }));
        } catch (error) {}
    }

    function ensureStyle(context) {
        var doc = context.doc;
        if (doc.getElementById(styleId) || !doc.documentElement) return;
        var style = doc.createElement('style');
        style.id = styleId;
        style.textContent = '.embyPortraitFitTools{box-sizing:border-box;pointer-events:auto;font:13px/1.4 Arial,sans-serif;color:#fff}.embyPortraitFitTools[hidden],.embyPortraitFitPanel[hidden]{display:none!important}.embyPortraitFitTools button{font:inherit;border:1px solid rgba(255,255,255,.3);border-radius:5px;color:#fff;background:rgba(20,20,20,.85);padding:6px 9px;cursor:pointer}.embyPortraitFitTools button:disabled{opacity:.4;cursor:default}.embyPortraitFitTools button[aria-pressed="true"]{border-color:#62d7e6;background:#176471}.embyPortraitFitFloating{position:fixed;z-index:9}.embyPortraitFitPortal{z-index:1000002}.embyPortraitFitToggle{white-space:nowrap;touch-action:manipulation}.embyPortraitFitPanel{position:fixed;z-index:1000003;box-sizing:border-box;width:290px;max-width:calc(100vw - 16px);max-height:calc(100vh - 60px);overflow:auto;padding:12px;border:1px solid #555;border-radius:8px;background:rgba(24,24,24,.97);box-shadow:0 6px 25px #0008;text-align:left}.embyPortraitFitModes,.embyPortraitFitPresets{display:flex;gap:6px;margin-bottom:9px;flex-wrap:wrap}.embyPortraitFitPanel label{display:block;margin:5px 0}.embyPortraitFitPanel input[type="range"]{display:block;width:100%;margin:8px 0 10px;accent-color:#62d7e6;touch-action:none}.embyPortraitFitHint{margin:8px 0 0;opacity:.75;font-size:12px}.embyPortraitFitDrag{width:100%}.embyPortraitFitReset{width:100%;margin-top:8px}.embyPortraitFitClose{float:right;padding:1px 6px!important}.embyPortraitFitHeading{margin:0 0 12px;font-weight:600}.embyPortraitFitTools:focus-within{opacity:1}';
        (doc.head || doc.documentElement).appendChild(style);
    }

    function visible(video) {
        if (!video.isConnected || !video.getClientRects().length) return false;
        if (video.closest('[inert]')) return false;
        for (var node = video; node && node.nodeType === 1; node = node.parentElement) {
            if (node.hidden || node.getAttribute('aria-hidden') === 'true' || node.classList.contains('hide')) return false;
        }
        return true;
    }

    function viewport(video) {
        var doc = video.ownerDocument;
        if ((doc.fullscreenElement || doc.webkitFullscreenElement) === video) {
            var width = video.clientWidth || doc.defaultView.innerWidth;
            var height = video.clientHeight || doc.defaultView.innerHeight;
            return { host: null, rect: { left: 0, top: 0, width: width, height: height, right: width, bottom: height } };
        }
        var host = video.closest('[data-emby-portrait-viewport], .htmlVideoPlayerContainer, .tile') || video.parentElement;
        var rect = host && host.getBoundingClientRect();
        if (rect && rect.width && rect.height) {
            var left = rect.left + (host.clientLeft || 0), top = rect.top + (host.clientTop || 0);
            var width = host.clientWidth || rect.width, height = host.clientHeight || rect.height;
            rect = { left: left, top: top, width: width, height: height, right: left + width, bottom: top + height };
        }
        if (!rect || !rect.width || !rect.height) {
            // clientWidth/clientHeight are layout dimensions unaffected by our scale.
            var box = video.getBoundingClientRect();
            var item = controllers.get(video), applied = item && item.applied && item.geometry;
            var z = applied ? item.zoom : 1;
            var w = video.clientWidth || video.offsetWidth || box.width / z;
            var h = video.clientHeight || video.offsetHeight || box.height / z;
            var left = box.left - (1 - z) * w * (applied ? item.geometry.x : 50) / 100;
            var top = box.top - (1 - z) * h * (applied ? item.geometry.y : 50) / 100;
            rect = { left: left, top: top, width: w, height: h, right: left + w, bottom: top + h };
        }
        return { host: host, rect: rect };
    }

    function restoreProperty(style, name, original) {
        if (original.value) style.setProperty(name, original.value, original.priority);
        else style.removeProperty(name);
    }

    function releaseHost(controller) {
        var host = controller.clipHost;
        if (!host) return;
        var entry = hostStyles.get(host);
        controller.clipHost = null;
        if (!entry) return;
        entry.users = entry.users.filter(function (item) { return item !== controller; });
        if (!entry.users.length) {
            Object.keys(entry.original).forEach(function (name) { restoreProperty(host.style, name, entry.original[name]); });
            hostStyles.delete(host);
        } else if (entry.users.some(function (item) { return item.editing; })) host.style.setProperty('touch-action', 'none', 'important');
        else restoreProperty(host.style, 'touch-action', entry.original['touch-action']);
    }

    function prepareHost(controller, host) {
        if (controller.clipHost !== host) releaseHost(controller);
        if (!host) return;
        var entry = hostStyles.get(host);
        if (!entry) {
            entry = { users: [], original: {} };
            ['overflow', 'overflow-x', 'overflow-y', 'touch-action'].forEach(function (name) {
                entry.original[name] = { value: host.style.getPropertyValue(name), priority: host.style.getPropertyPriority(name) };
            });
            hostStyles.set(host, entry);
        }
        if (entry.users.indexOf(controller) < 0) entry.users.push(controller);
        controller.clipHost = host;
        host.style.setProperty('overflow', 'hidden', 'important');
        if (entry.users.some(function (item) { return item.editing; })) host.style.setProperty('touch-action', 'none', 'important');
        else restoreProperty(host.style, 'touch-action', entry.original['touch-action']);
    }

    function restore(controller) {
        releaseHost(controller);
        if (!controller.original) return;
        properties.forEach(function (name) {
            var previous = controller.original[name];
            restoreProperty(controller.video.style, name, previous);
        });
        controller.original = null;
        controller.applied = false;
    }

    function captureStyles(controller) {
        if (controller.original) return;
        controller.original = {};
        properties.forEach(function (name) {
            controller.original[name] = { value: controller.video.style.getPropertyValue(name),
                priority: controller.video.style.getPropertyPriority(name) };
        });
    }

    function originalTransform(controller) {
        var video = controller.video, style = video.style, saved = {};
        ['transform', 'transform-origin'].forEach(function (name) {
            saved[name] = { value: style.getPropertyValue(name), priority: style.getPropertyPriority(name) };
            restoreProperty(style, name, controller.original[name]);
        });
        // Resolve percentages after the video has its current layout dimensions;
        // caching the computed translate matrix would drift after a resize.
        var computed = controller.doc.defaultView.getComputedStyle ? controller.doc.defaultView.getComputedStyle(video) : style;
        var value = computed.getPropertyValue('transform');
        ['transform', 'transform-origin'].forEach(function (name) { restoreProperty(style, name, saved[name]); });
        return value && value !== 'none' ? value : '';
    }

    function finishDrag(controller, allowAuxclick) {
        cancelTouch(controller);
        var drag = controller.drag;
        controller.drag = null;
        if (controller.context.middleAux && controller.context.middleAux.controller === controller) controller.context.middleAux = null;
        if (drag && drag.kind === 'middle' && allowAuxclick) {
            // auxclick follows pointerup, including when capture retargets the
            // release outside the tile. Do not retain it for a later gesture.
            controller.context.middleAux = { controller: controller, until: Date.now() + 500 };
        }
        // Clear state before release: lostpointercapture can be synchronous.
        if (drag && drag.target && drag.target.releasePointerCapture) {
            try { drag.target.releasePointerCapture(drag.id); } catch (error) {}
        }
    }

    function closePanel(controller) {
        controller.open = false;
        controller.anchor = null;
        controller.editing = false;
        finishDrag(controller);
        update(controller);
    }

    function button(doc, label, handler, cleanup) {
        var element = doc.createElement('button');
        element.type = 'button';
        element.textContent = label;
        listen(element, 'click', function (event) {
            event.preventDefault();
            event.stopPropagation();
            handler();
        }, false, cleanup);
        return element;
    }

    function change(controller, values) {
        if (values.mode != null) controller.mode = values.mode === 'cover' ? 'cover' : 'contain';
        if (values.x != null) controller.x = clamp(values.x);
        if (values.y != null) controller.y = clamp(values.y);
        if (values.zoom != null) controller.zoom = zoomValue(values.zoom);
        finishDragIfReset(controller, values);
        save(controller);
        update(controller);
    }

    function finishDragIfReset(controller, values) {
        if (values.reset) { controller.editing = false; finishDrag(controller); }
    }

    function createTools(controller) {
        var doc = controller.doc, cleanup = controller.cleanup;
        var root = doc.createElement('div');
        root.className = 'embyPortraitFitTools';
        ['keydown', 'keyup'].forEach(function (name) {
            // Let native ranges/buttons handle Arrow/Home/End/Space/Tab, while
            // shielding them from the player's global pause/fullscreen shortcuts.
            listen(root, name, function (event) { event.stopPropagation(); }, false, cleanup);
        });
        var toggle = button(doc, '画面缩放', function () {
            controller.context.items.forEach(function (other) {
                if (other !== controller && other.open) closePanel(other);
            });
            controller.anchor = !controller.open ? controller.ui.toggle.getBoundingClientRect() : null;
            controller.open = !controller.open;
            if (!controller.open) { controller.editing = false; finishDrag(controller); }
            update(controller);
            if (controller.open) controller.ui.panel.scrollTop = 0;
        }, cleanup);
        toggle.className = 'embyPortraitFitToggle';
        toggle.title = '画面缩放';
        toggle.setAttribute('aria-label', '画面缩放与裁切位置');
        toggle.setAttribute('aria-expanded', 'false');
        var panel = doc.createElement('div');
        panel.className = 'embyPortraitFitPanel';
        panel.setAttribute('role', 'group');
        panel.setAttribute('aria-label', '画面缩放设置');
        panel.hidden = true;
        var heading = doc.createElement('div');
        heading.className = 'embyPortraitFitHeading';
        var close = button(doc, '×', function () { closePanel(controller); }, cleanup);
        close.className = 'embyPortraitFitClose';
        close.setAttribute('aria-label', '关闭画面缩放设置');
        heading.appendChild(close);
        heading.appendChild(doc.createTextNode('画面缩放'));
        var modes = doc.createElement('div');
        modes.className = 'embyPortraitFitModes';
        var contain = button(doc, '适应画面', function () { change(controller, { mode: 'contain' }); }, cleanup);
        var cover = button(doc, '铺满画面', function () { change(controller, { mode: 'cover' }); }, cleanup);
        modes.appendChild(contain); modes.appendChild(cover);
        var presets = doc.createElement('div');
        presets.className = 'embyPortraitFitPresets';
        var presetValues = [{ x: 0 }, { x: 50, y: 50 }, { x: 100 }, { y: 0 }, { y: 100 }];
        var presetButtons = presetValues.map(function (values, index) {
            var element = button(doc, ['左侧', '居中', '右侧', '上方', '下方'][index], function () { change(controller, values); }, cleanup);
            presets.appendChild(element);
            return element;
        });
        function slider(name, key, minimum, maximum, step, factor) {
            var label = doc.createElement('label'), output = doc.createElement('span'), input = doc.createElement('input');
            input.type = 'range'; input.min = String(minimum); input.max = String(maximum); input.step = String(step);
            input.setAttribute('aria-label', name);
            label.appendChild(output); label.appendChild(input);
            listen(input, 'input', function (event) {
                event.stopPropagation(); var values = {}; values[key] = Number(input.value) / factor; change(controller, values);
            }, false, cleanup);
            return { label: label, output: output, input: input };
        }
        var scale = slider('缩放倍率', 'zoom', 100, 500, 1, 100);
        var horizontal = slider('裁切水平位置', 'x', 0, 100, 1, 1);
        var vertical = slider('裁切垂直位置', 'y', 0, 100, 1, 1);
        var drag = button(doc, '拖动选择画面', function () {
            controller.editing = !controller.editing;
            finishDrag(controller);
            update(controller);
        }, cleanup);
        drag.className = 'embyPortraitFitDrag';
        var reset = button(doc, '重置画面', function () { change(controller, { mode: 'contain', zoom: 1, x: 50, y: 50, reset: true }); }, cleanup);
        reset.className = 'embyPortraitFitReset';
        var hint = doc.createElement('p'); hint.className = 'embyPortraitFitHint';
        panel.appendChild(heading); panel.appendChild(modes); panel.appendChild(scale.label); panel.appendChild(presets);
        panel.appendChild(horizontal.label); panel.appendChild(vertical.label); panel.appendChild(drag); panel.appendChild(reset); panel.appendChild(hint);
        root.appendChild(toggle); root.appendChild(panel);
        controller.ui = { root: root, toggle: toggle, panel: panel, contain: contain, cover: cover,
            presets: presetButtons, presetValues: presetValues, scale: scale, horizontal: horizontal, vertical: vertical, drag: drag, hint: hint };
    }

    function mountTools(controller, rect) {
        var doc = controller.doc, ui = controller.ui;
        var full = doc.fullscreenElement || doc.webkitFullscreenElement;
        var tile = controller.video.closest('.tile');
        var stage = tile && tile.closest('#stage');
        if (stage) {
            // The tile owns both controls. Only the video inside it is scaled.
            // This also keeps an open panel with its video when tiles move.
            if (ui.root.parentNode !== tile) tile.appendChild(ui.root);
            ui.root.classList.toggle('is-editing', controller.editing);
            ui.toggle.setAttribute('aria-label', '画面缩放 · ' + tile.getAttribute('aria-label'));
            hidden(ui.root, !controller.visible || (stage.classList.contains('controls-hidden') && !controller.open) ||
                full === controller.video);
            return;
        }
        var nativePlayer = controller.video.closest('.htmlVideoPlayerContainer');
        var toolbar = nativePlayer && !tile ? Array.prototype.slice.call(doc.querySelectorAll('.videoOsdBottom-buttons-topright')).filter(function (node) {
            return node.getClientRects().length;
        }).pop() : null;
        // Emby hides the whole OSD after a delay. Keep an open editor outside
        // that subtree so its slider and finish button remain usable.
        var useToolbar = controller.open ? null : toolbar;
        var parent = useToolbar || (full && full.tagName !== 'VIDEO' && full.contains(controller.video) ? full : doc.body);
        if (!parent) return;
        if (ui.root.parentNode !== parent) parent.appendChild(ui.root);
        ui.root.classList.toggle('embyPortraitFitFloating', !useToolbar);
        ui.root.classList.toggle('embyPortraitFitPortal', !!(toolbar && controller.open));
        if (!useToolbar) {
            var anchor = controller.open && controller.anchor;
            ui.root.style.left = Math.max(8, Math.min(doc.defaultView.innerWidth - 100, anchor ? anchor.left : rect.right - 100)) + 'px';
            ui.root.style.top = Math.max(8, Math.min(doc.defaultView.innerHeight - 40, anchor ? anchor.top : rect.top + (tile ? 44 : 12))) + 'px';
        } else {
            ui.root.style.removeProperty('left'); ui.root.style.removeProperty('top');
        }
        var toggleRect = ui.toggle.getBoundingClientRect();
        var width = Math.min(290, Math.max(0, doc.defaultView.innerWidth - 16));
        ui.panel.style.left = Math.max(8, Math.min(doc.defaultView.innerWidth - width - 8, toggleRect.right - width)) + 'px';
        var height = ui.panel.getBoundingClientRect().height || 270;
        var top = toolbar ? toggleRect.top - height - 8 : toggleRect.bottom + 6;
        ui.panel.style.top = Math.max(8, Math.min(doc.defaultView.innerHeight - height - 8, top)) + 'px';
        var idle = !!controller.video.closest('.controls-hidden');
        hidden(ui.root, !controller.visible || (idle && !controller.open) || full === controller.video);
    }

    function update(controller) {
        if (controller.destroyed) return;
        var video = controller.video;
        var fullscreen = controller.doc.fullscreenElement || controller.doc.webkitFullscreenElement || null;
        if (controller.fullscreen !== fullscreen) {
            controller.fullscreen = fullscreen;
            controller.editing = false; finishDrag(controller); restore(controller);
        }
        var source = (video.getAttribute('src') || '') + '|' + (video.currentSrc || '');
        if (controller.source !== source) {
            controller.source = source;
            controller.editing = false;
            controller.open = false;
            finishDrag(controller);
            restore(controller);
        }
        var view = viewport(video), rect = view.rect;
        controller.visible = visible(video) && !controller.ended && video.videoWidth > 0 && video.videoHeight > 0;
        if (!controller.visible && controller.context.web) controller.open = false;
        controller.viewport = rect;
        controller.geometry = geometry(video.videoWidth, video.videoHeight, rect.width, rect.height, controller.x, controller.y, controller.zoom, controller.mode);
        var apply = controller.visible && controller.geometry.eligible;
        var movable = apply && (controller.geometry.overflowX > 0 || controller.geometry.overflowY > 0);
        if (!movable) {
            controller.editing = false;
            // Still own a middle press over a loaded 1x video, so trying to
            // pan cannot start the browser's automatic page scrolling.
            if (controller.drag && controller.drag.kind !== 'middle') finishDrag(controller);
        }
        if (apply) {
            captureStyles(controller);
            var position = controller.geometry.x + '% ' + controller.geometry.y + '%';
            video.style.setProperty('object-fit', controller.mode, 'important');
            video.style.setProperty('object-position', position, 'important');
            // Normalize the video box before resolving a stylesheet percentage
            // translation used to center the original player element.
            if (view.host) {
                ['width', 'height'].forEach(function (name) { video.style.setProperty(name, '100%', 'important'); });
                ['max-width', 'max-height'].forEach(function (name) { video.style.setProperty(name, 'none', 'important'); });
            }
            if (controller.zoom > 1) {
                // Identical object-position and transform-origin align the scaled
                // content edge, not the video element's letterbox edge. Preserve
                // stylesheet translations used by existing player layouts.
                var baseTransform = originalTransform(controller);
                video.style.setProperty('transform', (baseTransform ? baseTransform + ' ' : '') + 'scale(' + controller.zoom + ')', 'important');
                video.style.setProperty('transform-origin', position, 'important');
            } else {
                restoreProperty(video.style, 'transform', controller.original.transform);
                restoreProperty(video.style, 'transform-origin', controller.original['transform-origin']);
            }
            // Explicit viewport hosts promise that the video may fill their box.
            // Emby and the multiwindow player already use this 100% layout.
            if (controller.zoom > 1 || controller.editing) prepareHost(controller, view.host);
            else releaseHost(controller);
            var middleDragging = controller.drag && controller.drag.kind === 'middle';
            video.style.setProperty('cursor', middleDragging ? 'grabbing' : controller.editing ? 'grab' : controller.original.cursor.value,
                middleDragging || controller.editing ? 'important' : controller.original.cursor.priority);
            video.style.setProperty('touch-action', controller.editing ? 'none' : controller.original['touch-action'].value, controller.editing ? 'important' : controller.original['touch-action'].priority);
            controller.applied = true;
        } else {
            controller.editing = false;
            finishDrag(controller);
            restore(controller);
        }
        var ui = controller.ui;
        hidden(ui.panel, !controller.open);
        ui.toggle.setAttribute('aria-expanded', String(controller.open));
        ui.toggle.setAttribute('aria-pressed', String(apply && (controller.mode === 'cover' || controller.zoom > 1)));
        ui.contain.setAttribute('aria-pressed', String(controller.mode === 'contain'));
        ui.cover.setAttribute('aria-pressed', String(controller.mode === 'cover'));
        ui.presets.forEach(function (element, index) {
            var values = ui.presetValues[index];
            element.disabled = values.x != null && values.y != null ? !movable
                : values.x != null ? !controller.geometry.overflowX : !controller.geometry.overflowY;
            element.setAttribute('aria-pressed', String(apply &&
                (values.x == null || Math.abs(controller.geometry.x - values.x) < .5) &&
                (values.y == null || Math.abs(controller.geometry.y - values.y) < .5)));
        });
        ui.scale.input.disabled = !apply;
        ui.scale.input.value = String(Math.round(controller.zoom * 100));
        text(ui.scale.output, '缩放倍率：' + Math.round(controller.zoom * 100) + '%');
        ui.horizontal.input.disabled = !controller.geometry.overflowX;
        ui.vertical.input.disabled = !controller.geometry.overflowY;
        ui.horizontal.input.value = String(controller.geometry.x == null ? 50 : controller.geometry.x);
        ui.vertical.input.value = String(controller.geometry.y == null ? 50 : controller.geometry.y);
        text(ui.horizontal.output, '水平位置：' + Math.round(controller.geometry.x == null ? 50 : controller.geometry.x) + '%');
        text(ui.vertical.output, '垂直位置：' + Math.round(controller.geometry.y == null ? 50 : controller.geometry.y) + '%');
        ui.drag.disabled = !movable;
        ui.drag.setAttribute('aria-pressed', String(controller.editing));
        text(ui.drag, controller.editing ? '完成画面选择' : '拖动选择画面');
        text(ui.hint, controller.editing ? '拖动画面选择位置，点击完成或按 Esc 退出。'
            : apply ? '双指缩放，放大后单指拖动。鼠标滚轮缩放，按住中键平移。' : '读取视频尺寸后即可调整画面。');
        mountTools(controller, rect);
    }

    function createController(context, video) {
        var localView = context.web || !!video.closest('#stage.touch-player');
        var prefs = localView ? {mode: 'contain', x: 50, y: 50, zoom: 1} : preferences(context.doc);
        var controller = { context: context, doc: context.doc, video: video, localView: localView, mode: prefs.mode, x: prefs.x, y: prefs.y, zoom: prefs.zoom,
            cleanup: [], original: null, source: null, applied: false, open: false, editing: false,
            ended: !!video.ended, destroyed: false, drag: null };
        controllers.set(video, controller);
        context.items.push(controller);
        createTools(controller);
        if (video.closest('.tile')) {
            // On touch browsers a native fling can consume the next button tap
            // even with touch-action:none. Leave ordinary taps and controls alone.
            function avoidPageGesture(event) {
                if (controller.touch && event.cancelable &&
                    (controller.touch.moved || event.touches.length > 1)) event.preventDefault();
            }
            ['touchstart', 'touchmove'].forEach(function (type) {
                listen(video, type, avoidPageGesture, { passive: false }, controller.cleanup);
            });
        }
        ['loadedmetadata', 'loadeddata', 'play'].forEach(function (name) {
            listen(video, name, function () { controller.ended = false; update(controller); }, false, controller.cleanup);
        });
        ['ended', 'emptied'].forEach(function (name) {
            listen(video, name, function () { controller.ended = true; closePanel(controller); }, false, controller.cleanup);
        });
        if (context.win.ResizeObserver) {
            controller.resize = new context.win.ResizeObserver(function () { update(controller); });
            controller.resize.observe(video);
            if (video.parentElement) controller.resize.observe(video.parentElement);
        }
        update(controller);
        return controller;
    }

    function destroyController(controller) {
        if (controller.destroyed) return;
        controller.destroyed = true;
        finishDrag(controller);
        restore(controller);
        controller.cleanup.forEach(function (remove) { remove(); });
        if (controller.resize) controller.resize.disconnect();
        controller.ui.root.remove();
        controllers.delete(controller.video);
    }

    function refresh(context) {
        if (context.destroyed) return;
        ensureStyle(context);
        context.items = context.items.filter(function (controller) {
            if (!controller.video.isConnected || controller.video.ownerDocument !== context.doc) { destroyController(controller); return false; }
            update(controller); return true;
        });
        Array.prototype.forEach.call(context.doc.querySelectorAll('video'), function (video) {
            if (!controllers.has(video)) createController(context, video);
        });
        var children = [];
        Array.prototype.forEach.call(context.doc.querySelectorAll('iframe'), function (frame) {
            try {
                if (frame.contentDocument && frame.contentDocument.documentElement) {
                    children.push(frame.contentDocument);
                    attach(frame.contentDocument);
                }
            } catch (error) {}
        });
        context.children.forEach(function (doc) { if (children.indexOf(doc) < 0) detach(doc); });
        context.children = children;
    }

    function schedule(context) {
        if (context.pending || context.destroyed) return;
        context.pending = context.win.requestAnimationFrame(function () { context.pending = 0; refresh(context); });
    }

    function eventTarget(event) {
        return event.target && event.target.nodeType === 3 ? event.target.parentElement : event.target;
    }

    function selectionController(context, event, direct) {
        var target = eventTarget(event);
        if (!target || !target.closest || target.closest('button,input,select,textarea,label,a,[role="slider"],[role="button"],[contenteditable],.embyPortraitFitTools,.drag-handle,.close,.controls,.status,#windowTools,.videoOsdPositionContainer')) return null;
        return context.items.slice().reverse().filter(function (controller) {
            if (!controller.applied || (!direct && !controller.editing) || !visible(controller.video)) return false;
            var rect = controller.viewport;
            if (!rect) return false;
            var targetTile = target.closest('.tile');
            var ownTile = controller.video.closest('.tile');
            if (targetTile && targetTile !== ownTile) return false;
            var fullscreen = context.doc.fullscreenElement || context.doc.webkitFullscreenElement;
            var nativeFullscreen = fullscreen === controller.video;
            // A grid gap, a separate overlay or an enlarged sibling video's
            // bounding box is not the visible viewport of this video.
            var host = controller.video.closest('[data-emby-portrait-viewport], .tile');
            if (direct && (nativeFullscreen ? target !== controller.video : host && !host.contains(target))) return false;
            var left = Math.max(0, rect.left), top = Math.max(0, rect.top);
            var right = Math.min(context.win.innerWidth, rect.right), bottom = Math.min(context.win.innerHeight, rect.bottom);
            for (var parent = nativeFullscreen ? null : controller.video.parentElement; parent && parent !== context.doc.documentElement; parent = parent.parentElement) {
                var computed = context.win.getComputedStyle && context.win.getComputedStyle(parent);
                if (!computed) continue;
                var overflow = computed.getPropertyValue('overflow');
                var clipX = /hidden|clip|scroll|auto/.test(computed.getPropertyValue('overflow-x') || overflow);
                var clipY = /hidden|clip|scroll|auto/.test(computed.getPropertyValue('overflow-y') || overflow);
                if (clipX || clipY) {
                    var box = parent.getBoundingClientRect();
                    if (clipX) { left = Math.max(left, box.left + (parent.clientLeft || 0)); right = Math.min(right, box.left + (parent.clientLeft || 0) + parent.clientWidth); }
                    if (clipY) { top = Math.max(top, box.top + (parent.clientTop || 0)); bottom = Math.min(bottom, box.top + (parent.clientTop || 0) + parent.clientHeight); }
                }
                // Fullscreen top-layer elements escape all ancestors above
                // their fullscreen root, including the tile's old clip box.
                if (parent === fullscreen) break;
            }
            return event.clientX >= left && event.clientX < right && event.clientY >= top && event.clientY < bottom;
        })[0] || null;
    }

    function stopGestureEvent(event) {
        event.preventDefault(); event.stopImmediatePropagation();
    }

    function zoomAtPointer(controller, zoom, clientX, clientY, dx, dy, initial) {
        var before = initial || controller.geometry, rect = controller.viewport;
        var after = geometry(controller.video.videoWidth, controller.video.videoHeight, rect.width, rect.height,
            controller.x, controller.y, zoom, controller.mode);
        function position(extent, sourceExtent, pointer, overflow, oldOverflow, oldPosition, delta) {
            if (!overflow) return 50;
            var oldSize = sourceExtent * before.scale;
            var oldStart = oldOverflow ? -oldOverflow * oldPosition / 100 : (extent - oldSize) / 2;
            var newStart = pointer + (delta || 0) - (pointer - oldStart) * after.scale / before.scale;
            return clamp(-newStart / overflow * 100);
        }
        return { zoom: zoom,
            x: position(rect.width, controller.video.videoWidth, clientX - rect.left, after.overflowX, before.overflowX, before.x, dx),
            y: position(rect.height, controller.video.videoHeight, clientY - rect.top, after.overflowY, before.overflowY, before.y, dy) };
    }

    function touchCenter(points) {
        var pair = Array.from(points.values()), a = pair[0], b = pair[1] || a;
        return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(b.x - a.x, b.y - a.y) };
    }

    function cancelTouch(item) {
        var touch = item.touch;
        if (!touch) return;
        item.touch = null;
        touch.tile.classList.toggle('touching-video', false);
        item.ui.root.classList.toggle('touching-video', false);
        touch.points.forEach(function (_, id) {
            try { item.video.releasePointerCapture(id); } catch (_) {}
        });
    }

    function beginTouch(item, event) {
        var touch = item.touch;
        if (!touch) {
            var tile = item.video.closest('.tile');
            tile.classList.toggle('touching-video', true);
            item.ui.root.classList.toggle('touching-video', true);
            item.touch = touch = { tile: tile, points: new Map(), moved: false };
        }
        if (touch.points.size >= 2) return;
        touch.points.set(event.pointerId, {x: event.clientX, y: event.clientY});
        try { item.video.setPointerCapture(event.pointerId); } catch (_) {}
        touch.origin = touchCenter(touch.points);
        if (touch.points.size === 2) {
            touch.moved = true;
            touch.zoom = item.zoom;
            touch.geometry = item.geometry;
            stopGestureEvent(event);
        }
    }

    function moveTouch(item, event) {
        var touch = item.touch;
        if (!touch || !touch.points.has(event.pointerId)) return;
        touch.points.set(event.pointerId, {x: event.clientX, y: event.clientY});
        var before = touch.origin, after = touchCenter(touch.points);
        var dx = after.x - before.x, dy = after.y - before.y;
        // Ignore tap jitter, then pan without a second threshold after a pinch.
        if (!touch.moved && Math.hypot(dx, dy) < 6) return;
        touch.moved = true;
        stopGestureEvent(event);
        if (touch.points.size === 1) {
            touch.origin = after;
            if (item.geometry.overflowX || item.geometry.overflowY) {
                change(item, zoomAtPointer(item, item.zoom, before.x, before.y, dx, dy));
            }
        } else if (before.distance > 1) {
            // A fixed baseline avoids drift when the two pointers move in
            // separate events or the gesture briefly crosses a zoom limit.
            var zoom = zoomValue(touch.zoom * after.distance / before.distance);
            change(item, zoomAtPointer(item, zoom, before.x, before.y, dx, dy, touch.geometry));
        } else {
            touch.origin = after;
        }
    }

    function endTouch(item, event, name) {
        var touch = item.touch;
        if (!touch || !touch.points.delete(event.pointerId)) return;
        if (name !== 'pointerup') touch.moved = true;
        if (touch.points.size) touch.origin = touchCenter(touch.points);
        else cancelTouch(item);
        // Only a genuine single tap should reach the player's controls.
        if (touch.moved && name === 'pointerup') stopGestureEvent(event);
    }

    function beginDrag(controller, event, kind) {
        controller.context.items.forEach(function (item) {
            if (item !== controller && item.drag && item.drag.id === event.pointerId) { finishDrag(item); update(item); }
        });
        finishDrag(controller);
        controller.drag = { kind: kind, startX: event.clientX, startY: event.clientY, x: controller.geometry.x, y: controller.geometry.y,
            id: event.pointerId, target: eventTarget(event) };
        if (controller.drag.target.setPointerCapture) {
            try { controller.drag.target.setPointerCapture(event.pointerId); } catch (error) {}
        }
        if (kind === 'middle') update(controller);
        stopGestureEvent(event);
    }

    function attach(doc) {
        doc = doc || document;
        var existing = documents.get(doc);
        if (existing && !existing.destroyed) { refresh(existing); return existing.handle; }
        if (!doc.defaultView) return null;
        var context = { doc: doc, win: doc.defaultView, cleanup: [], items: [], children: [], pending: 0, destroyed: false, middleAux: null,
            web: doc.body && doc.body.getAttribute('data-multi-window') === 'web' };
        documents.set(doc, context); contextList.push(context);
        context.handle = { refresh: function () { refresh(context); }, destroy: function () { detach(doc); } };
        var changed = function () { schedule(context); };
        ['resize', 'pageshow'].forEach(function (name) { listen(context.win, name, changed, false, context.cleanup); });
        listen(context.win, 'orientationchange', function () {
            context.items.forEach(cancelTouch);
            changed();
        }, false, context.cleanup);
        listen(context.win, 'pagehide', function (event) { if (!event.persisted) detach(doc); }, false, context.cleanup);
        ['fullscreenchange', 'webkitfullscreenchange'].forEach(function (name) { listen(doc, name, changed, false, context.cleanup); });
        listen(doc, 'visibilitychange', function () {
            if (doc.hidden) context.items.forEach(cancelTouch);
            changed();
        }, false, context.cleanup);
        listen(doc, 'load', function (event) { if (event.target && event.target.tagName === 'IFRAME') schedule(context); }, true, context.cleanup);
        listen(doc, 'keydown', function (event) {
            if (event.key !== 'Escape') return;
            context.middleAux = null;
            context.items.forEach(function (controller) {
                if (controller.open) closePanel(controller);
                else if (controller.drag) { finishDrag(controller); update(controller); }
            });
        }, true, context.cleanup);
        listen(doc, 'wheel', function (event) {
            // Preserve browser pinch/zoom and horizontal scrolling. Small
            // touchpad deltas remain smooth; a page/notch can never jump 5x.
            if (event.ctrlKey || event.metaKey || event.shiftKey) return;
            var delta = Number(event.deltaY), horizontal = Number(event.deltaX) || 0;
            if (!isFinite(delta) || !delta || Math.abs(horizontal) >= Math.abs(delta)) return;
            var item = selectionController(context, event, true);
            if (!item) return;
            update(item);
            if (!item.applied) return;
            var unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? item.viewport.height : 1;
            var pixels = Math.max(-100, Math.min(100, delta * unit));
            var zoom = zoomValue(item.zoom * Math.exp(-pixels * .0015));
            if (Math.abs(zoom - item.zoom) > .000001) {
                finishDrag(item);
                change(item, zoomAtPointer(item, zoom, event.clientX, event.clientY));
            }
            stopGestureEvent(event);
        }, { capture: true, passive: false }, context.cleanup);
        listen(doc, 'pointerdown', function (event) {
            context.middleAux = null;
            if (event.button === 1 && (!event.pointerType || event.pointerType === 'mouse')) {
                var middle = selectionController(context, event, true);
                if (middle) { update(middle); if (middle.applied) beginDrag(middle, event, 'middle'); }
                return;
            }
            if (event.button != null && event.button !== 0) return;
            if (event.pointerType === 'touch') {
                var touch = selectionController(context, event, true);
                if (touch && touch.video.closest('.tile')) {
                    beginTouch(touch, event);
                    return;
                }
            }
            var item = selectionController(context, event);
            if (!item) return;
            beginDrag(item, event, 'edit');
        }, { capture: true, passive: false }, context.cleanup);
        // Cancel the mouse default as well as pointerdown: browser automatic
        // scrolling is a mousedown/auxclick action on some platforms.
        listen(doc, 'mousedown', function (event) {
            if (event.button !== 1) return;
            var active = context.items.some(function (item) { return item.drag && item.drag.kind === 'middle'; });
            if (active || selectionController(context, event, true)) stopGestureEvent(event);
        }, { capture: true, passive: false }, context.cleanup);
        listen(doc, 'auxclick', function (event) {
            if (event.button !== 1) return;
            var pending = context.middleAux && context.middleAux.until >= Date.now();
            context.middleAux = null;
            if (pending || selectionController(context, event, true)) stopGestureEvent(event);
        }, { capture: true, passive: false }, context.cleanup);
        listen(doc, 'click', function (event) {
            if (selectionController(context, event)) { event.preventDefault(); event.stopImmediatePropagation(); }
        }, true, context.cleanup);
        listen(doc, 'dblclick', function (event) {
            if (selectionController(context, event)) { event.preventDefault(); event.stopImmediatePropagation(); }
        }, true, context.cleanup);
        listen(doc, 'pointermove', function (event) {
            context.items.forEach(function (controller) {
                if (event.pointerType === 'touch') moveTouch(controller, event);
                if (!controller.drag || controller.drag.id !== event.pointerId) return;
                if (controller.drag.kind === 'middle' && event.buttons != null && !(event.buttons & 4)) {
                    finishDrag(controller); update(controller); return;
                }
                var shape = controller.geometry, values = {};
                if (shape.overflowX > 0) values.x = controller.drag.x - (event.clientX - controller.drag.startX) / shape.overflowX * 100;
                if (shape.overflowY > 0) values.y = controller.drag.y - (event.clientY - controller.drag.startY) / shape.overflowY * 100;
                change(controller, values);
                stopGestureEvent(event);
            });
        }, { capture: true, passive: false }, context.cleanup);
        ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (name) {
            listen(doc, name, function (event) {
                context.items.forEach(function (controller) {
                    endTouch(controller, event, name);
                    if (controller.drag && controller.drag.id === event.pointerId) {
                        finishDrag(controller, name === 'pointerup'); update(controller);
                        if (name !== 'lostpointercapture') stopGestureEvent(event);
                    }
                });
            }, true, context.cleanup);
        });
        // Releasing only the middle button while another button remains held
        // need not emit pointerup. Mouseup is the compatible final safeguard.
        listen(doc, 'mouseup', function (event) {
            if (event.button !== 1) return;
            context.items.forEach(function (controller) {
                if (controller.drag && controller.drag.kind === 'middle') {
                    finishDrag(controller, true); update(controller); stopGestureEvent(event);
                }
            });
        }, true, context.cleanup);
        listen(context.win, 'blur', function () {
            context.middleAux = null;
            context.items.forEach(function (controller) {
                cancelTouch(controller);
                if (controller.drag) { finishDrag(controller); update(controller); }
            });
        }, false, context.cleanup);
        if (context.win.MutationObserver) {
            context.observer = new context.win.MutationObserver(function (records) {
                // A changing playback clock or slider caption does not move a tile.
                if (records && records.every(function (record) {
                    return record.target.closest && record.target.closest('.time, .embyPortraitFitTools');
                })) return;
                changed();
            });
            // Observing Document, rather than its current documentElement, also
            // survives the Tampermonkey player replacing the entire root tree.
            context.observer.observe(doc, { childList: true, subtree: true, attributes: true,
                attributeFilter: ['src', 'class', 'hidden', 'aria-hidden', 'inert', 'data-emby-portrait-viewport'] });
        }
        refresh(context);
        return context.handle;
    }

    function detach(doc) {
        var context = documents.get(doc || document);
        if (!context || context.destroyed) return;
        context.destroyed = true;
        if (context.observer) context.observer.disconnect();
        if (context.pending) context.win.cancelAnimationFrame(context.pending);
        context.cleanup.forEach(function (remove) { remove(); });
        context.items.forEach(destroyController);
        context.children.forEach(detach);
        var style = context.doc.getElementById(styleId);
        if (style) style.remove();
        documents.delete(context.doc);
        contextList = contextList.filter(function (value) { return value !== context; });
    }

    window.EmbyPortraitFit = {
        version: '2.2.2', attach: attach, detach: detach, geometry: geometry,
        set: function (video, values) {
            attach(video.ownerDocument);
            var controller = controllers.get(video);
            if (controller) change(controller, values || {});
        },
        getState: function (video) {
            var controller = controllers.get(video);
            return controller ? { mode: controller.mode, x: controller.x, y: controller.y, zoom: controller.zoom, applied: controller.applied,
                eligible: !!(controller.geometry && controller.geometry.eligible), editing: controller.editing } : null;
        }
    };
    attach(document);
}());

}
function runPlayer() {
// Build a seekable MP4 in memory. Only sample tables and timestamps change.
// Audio and video samples are slices of the same static Emby source.
var EmbyOriginalClip = (function () {
    'use strict';

    const MiB = 1024 * 1024;
    const MAX_INDEX = 24 * MiB;
    const MAX_SAMPLES = 8000000;

    function check(ok, message) {
        if (!ok) throw new Error(message || '不支持该 MP4 索引');
    }

    function view(bytes) {
        return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }

    function integer(data, offset, wide, signed) {
        const value = wide ?
            Number(signed ? data.getBigInt64(offset) : data.getBigUint64(offset)) :
            (signed ? data.getInt32(offset) : data.getUint32(offset));
        check(Number.isSafeInteger(value));
        return value;
    }

    function words(...values) {
        const result = new Uint8Array(values.length * 4);
        const data = view(result);
        values.forEach((value, i) => data.setUint32(i * 4, value));
        return result;
    }

    function join(...parts) {
        const result = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
        let pos = 0;
        for (const part of parts) {
            result.set(part, pos);
            pos += part.length;
        }
        return result;
    }

    function box(type, ...parts) {
        const bytes = join(new Uint8Array(8), ...parts);
        view(bytes).setUint32(0, bytes.length);
        for (let i = 0; i < 4; i++) bytes[4 + i] = type.charCodeAt(i);
        return bytes;
    }

    function tag(bytes, pos) {
        return String.fromCharCode(...bytes.subarray(pos, pos + 4));
    }

    function header(bytes, available) {
        const data = view(bytes);
        const size = data.getUint32(0);
        const length = size === 1 ? integer(data, 8, true) : size || available;
        const skip = size === 1 ? 16 : 8;
        check(length >= skip && length <= available);
        return {type: tag(bytes, 4), length, skip};
    }

    function children(bytes) {
        const result = {};
        for (let pos = 0, count = 0; pos < bytes.length;) {
            check(++count <= 256);
            const {type, length, skip} = header(bytes.subarray(pos), bytes.length - pos);
            const raw = bytes.subarray(pos, pos + length);
            const body = raw.subarray(skip);
            const item = {raw, body, data: view(body), skip};
            if (type === 'trak') (result.trak ||= []).push(item);
            else result[type] = item;
            pos += length;
        }
        return result;
    }

    // Request explicit, bounded ranges. A proxy ignoring Range must never
    // cause an entire movie to be buffered as a fallback.
    function reader(url, signal) {
        let total, etag, prefix;
        async function read(start, length) {
            check(length > 0 && start >= 0 && (!total || start + length <= total));
            // A tail-indexed MP4 may already have its first media samples in
            // the header probe. Do not request those bytes a second time.
            if (prefix && start < prefix.length) {
                const known = prefix.subarray(start, start + length);
                return known.length === length ? known : join(known, await read(prefix.length, length - known.length));
            }
            const response = await fetch(url, {
                headers: {Range: 'bytes=' + start + '-' + (start + length - 1)},
                signal, credentials: 'omit', cache: 'no-store', maxResponseBytes: length
            });
            const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get('Content-Range'));
            const size = match && Number(match[3]);
            const version = response.headers.get('ETag');
            const count = Math.min(length, size - start);
            if (response.status !== 206 || !match || !Number.isSafeInteger(size) ||
                (total && total !== size) || (etag && version && etag !== version) ||
                count <= 0 || Number(match[1]) !== start || Number(match[2]) !== start + count - 1 ||
                Number(response.headers.get('Content-Length')) > count) {
                response.body?.cancel().catch(() => {});
                throw new Error('服务器未返回正确的原片字节范围');
            }
            total = size;
            etag = version || etag;
            const bytes = new Uint8Array(count);
            if (response.body?.getReader) {
                const input = response.body.getReader();
                let pos = 0;
                while (true) {
                    const {done, value} = await input.read();
                    if (done) break;
                    if (pos + value.length > count) {
                        input.cancel().catch(() => {});
                        throw new Error('原片响应超过请求范围');
                    }
                    bytes.set(value, pos);
                    pos += value.length;
                }
                check(pos === count);
            } else {
                const buffer = await response.arrayBuffer();
                check(buffer.byteLength === count);
                bytes.set(new Uint8Array(buffer));
            }
            return bytes;
        }

        async function index(limit) {
            prefix = await read(0, Math.min(16384, limit));
            let ftyp, moov;
            const media = [];
            // Skip mdat by its declared size, including 64-bit movie files
            // with the index at the end. Never scan compressed media for tags.
            for (let pos = 0, n = 0; pos < total;) {
                check(++n <= 64);
                // Ordinary headers are only eight bytes. Reading sixteen
                // would also fetch the next header or the first sample twice.
                check(total - pos >= 8);
                let buf = pos + 8 <= prefix.length ? prefix.subarray(pos) : await read(pos, 8);
                if (view(buf).getUint32(0) === 1 && buf.length < 16) {
                    buf = join(buf, await read(pos + buf.length, 16 - buf.length));
                }
                const {type, length, skip} = header(buf, total - pos);
                if (type === 'ftyp' || type === 'moov') {
                    check(length <= Math.min(limit, type === 'moov' ? MAX_INDEX : 4096));
                    const raw = buf.length >= length ? buf.subarray(0, length) :
                        join(buf, await read(pos + buf.length, length - buf.length));
                    if (type === 'ftyp') ftyp = raw;
                    else {
                        check(!moov);
                        moov = children(raw.subarray(skip));
                    }
                } else if (type === 'mdat') {
                    media.push({start: pos + skip, end: pos + length});
                } else check(type !== 'moof');
                pos += length;
            }
            check(ftyp && media.length && moov?.mvhd && !moov.mvex && moov.trak?.length <= 16);
            return {ftyp, moov, media};
        }
        return {read, index};
    }

    function clock(atom) {
        const wide = atom.body[0] === 1;
        check(atom.body[0] <= 1);
        const scale = atom.data.getUint32(wide ? 20 : 12);
        const duration = integer(atom.data, wide ? 24 : 16, wide);
        check(scale && duration);
        return {scale, duration};
    }

    function timed(atom, duration, track) {
        const wide = atom.body[0] === 1;
        const pos = atom.skip + (wide ? 24 : 16) + (track ? 4 : 0);
        check(duration > 0 && Number.isSafeInteger(duration) && (wide || duration < 0xffffffff));
        const result = atom.raw.slice();
        if (wide) view(result).setBigUint64(pos, BigInt(duration));
        else view(result).setUint32(pos, duration);
        return result;
    }

    function shiftSeconds(edts, movieScale, scale) {
        if (!edts) return 0;
        const {elst} = children(edts.body);
        const wide = elst.body[0] === 1;
        const count = elst.data.getUint32(4);
        check(count === 1 || count === 2);
        let delay = 0;
        for (let i = 0; i < count; i++) {
            const pos = 8 + i * (wide ? 20 : 12);
            const time = integer(elst.data, pos + (wide ? 8 : 4), wide, true);
            check(elst.data.getUint32(pos + (wide ? 16 : 8)) === 65536);
            if (i === count - 1) {
                check(time >= 0);
                return delay - time / scale;
            }
            check(time === -1);
            delay = integer(elst.data, pos, wide) / movieScale;
        }
    }

    function table(atom, stride) {
        const count = atom.data.getUint32(4);
        check(count > 0 && count <= MAX_SAMPLES && atom.body.length === 8 + count * stride);
        return count;
    }

    // stts and ctts are run-length encoded. Work on their runs without
    // allocating a timestamp object for every frame of a feature film.
    function timing(atom, samples, isDts) {
        const runs = table(atom, 8);
        const data = atom.data;
        let total = 0;
        for (let i = 0; i < runs; i++) {
            const n = data.getUint32(8 + 8 * i);
            check(n && (!isDts || data.getUint32(12 + 8 * i)));
            total += n;
        }
        check(total === samples);
        function lookup(target, byTime) {
            let sample = 0, ticks = 0;
            for (let i = 0; i < runs; i++) {
                const n = data.getUint32(8 + 8 * i);
                const delta = integer(data, 12 + 8 * i, false, !isDts && atom.body[0] === 1);
                if (byTime && ticks + delta * n > target)
                    return sample + Math.max(0, Math.floor((target - ticks) / delta));
                if (!byTime && sample + n > target)
                    return isDts ? ticks + (target - sample) * delta : delta;
                sample += n;
                ticks += delta * n;
            }
            return byTime ? sample : ticks;
        }
        function trim(first, last) {
            const result = new Uint8Array(Math.min(last - first, runs) * 8);
            const output = view(result);
            let sample = 0, count = 0;
            for (let i = 0; i < runs && sample < last; i++) {
                const end = sample + data.getUint32(8 + 8 * i);
                const n = Math.min(last, end) - Math.max(first, sample);
                if (n > 0) {
                    output.setUint32(count * 8, n);
                    output.setUint32(count * 8 + 4, data.getUint32(12 + 8 * i));
                    count++;
                }
                sample = end;
            }
            return box(isDts ? 'stts' : 'ctts', words(data.getUint32(0), count), result.subarray(0, count * 8));
        }
        return {lookup, trim};
    }

    function videoMime(codec, stsd) {
        // FullBox + entry count + VisualSampleEntry, then its codec configuration.
        const config = children(stsd.body.subarray(94));
        const hex = n => n.toString(16).padStart(2, '0');
        if (codec === 'avc1' || codec === 'avc3') {
            return codec + '.' + Array.from(config.avcC.body.subarray(1, 4), hex).join('');
        }
        if (codec === 'av01') {
            const [, profile, flags] = config.av1C.body;
            const level = String(profile & 31).padStart(2, '0') + (flags & 128 ? 'H' : 'M');
            return [codec, profile >> 5, level, flags & 64 ? (flags & 32 ? '12' : '10') : '08'].join('.');
        }
        const hvc = config.hvcC.body;
        const profile = ['', 'A', 'B', 'C'][hvc[1] >> 6] + (hvc[1] & 31);
        const level = (hvc[1] & 32 ? 'H' : 'L') + hvc[12];
        let bits = config.hvcC.data.getUint32(2), compat = 0;
        for (let i = 0; i < 32; i++, bits >>>= 1) compat = 2 * compat + (bits & 1);
        const constraints = Array.from(hvc.subarray(6, 12), hex);
        while (constraints.at(-1) === '00') constraints.pop();
        return [codec, profile, compat.toString(16), level, ...constraints].join('.');
    }

    function trackInfo(trak, movieScale) {
        const {tkhd, edts, mdia} = children(trak.body);
        const {mdhd, hdlr, minf} = children(mdia.body);
        const kind = tag(hdlr.body, 8);
        if (kind !== 'vide' && kind !== 'soun') return null;
        const {scale} = clock(mdhd);
        const {vmhd, smhd, dinf, stbl} = children(minf.body);
        const {dref} = children(dinf.body);
        check(dref.data.getUint32(4) === 1 && tag(dref.body, 12) === 'url ' && (dref.data.getUint32(16) & 1));
        const tables = children(stbl.body);
        const {stsd, stts, ctts, stss, stsz} = tables;
        const codec = tag(stsd.body, 12);
        check(stsd.data.getUint32(4) === 1 && stsd.data.getUint16(22) === 1 &&
            !tables.senc && !tables.saiz && !tables.saio);
        check(kind === 'vide' ? ['avc1', 'avc3', 'hev1', 'hvc1', 'av01'].includes(codec) : codec === 'mp4a');
        const count = stsz.data.getUint32(8);
        const fixed = stsz.data.getUint32(4);
        check(count && count <= MAX_SAMPLES && stsz.body.length === 12 + (fixed ? 0 : count * 4));
        const shift = shiftSeconds(edts, movieScale, scale);
        const decode = timing(stts, count, true);
        const composition = ctts && timing(ctts, count, false);
        const syncCount = stss && table(stss, 4);
        const syncAt = i => stss.data.getUint32(8 + i * 4) - 1;
        const sampleAt = seconds => decode.lookup((seconds - shift) * scale, true);
        function keyframe(start) {
            let first = Math.min(count - 1, sampleAt(Math.max(0, start - 0.5)));
            if (stss) {
                let i = 0;
                while (i + 1 < syncCount && syncAt(i + 1) <= first) i++;
                first = syncAt(i);
            }
            check(first >= 0 && first < count);
            const pts = decode.lookup(first) + (composition ? composition.lookup(first) : 0);
            const offset = Math.max(0, pts / scale + shift);
            check(offset <= start + 0.0001);
            return {first, offset};
        }

        function cut(offset, end, duration, videoFirst) {
            const first = kind === 'vide' ? videoFirst : sampleAt(offset - 0.1);
            const last = Math.min(count, sampleAt(end + 0.5) + 1);
            check(first < last);
            const base = decode.lookup(first);
            const ticks = decode.lookup(last) - base;
            const chunks = selectChunks(tables, first, last, fixed, count);
            function render() {
                const time = Math.round((offset - shift) * scale) - base;
                const delay = Math.max(0, Math.round(-time * movieScale / scale));
                const active = duration - delay;
                check(active > 0 && time < 0x80000000 && duration <= 0xffffffff);
                const edits = box('edts', box('elst', words(0, delay ? 2 : 1),
                    delay ? words(delay, -1, 65536) : words(),
                    words(active, Math.max(0, time), 65536)));
                const boxes = [stsd.raw, decode.trim(first, last)];
                if (composition) boxes.push(composition.trim(first, last));
                if (stss) {
                    let n = 0;
                    const entries = new Uint8Array(syncCount * 4);
                    const output = view(entries);
                    for (let i = 0; i < syncCount; i++) {
                        const frame = syncAt(i);
                        if (frame >= first && frame < last) output.setUint32(4 * n++, frame - first + 1);
                    }
                    check(n > 0 && output.getUint32(0) === 1);
                    boxes.push(box('stss', words(0, n), entries.subarray(0, n * 4)));
                }
                const sizes = fixed ? words() : stsz.body.subarray(12 + first * 4, 12 + last * 4);
                boxes.push(box('stsz', words(0, fixed, last - first), sizes), ...chunkTables(chunks));
                const info = box('minf', (kind === 'vide' ? vmhd : smhd).raw, dinf.raw, box('stbl', ...boxes));
                return box('trak', timed(tkhd, duration, true), edits,
                    box('mdia', timed(mdhd, ticks), hdlr.raw, info));
            }
            return {chunks, render};
        }

        // MSE needs an empty sample table in the initialization segment, then
        // the original decode times, composition offsets and sizes per sample.
        function fragmented() {
            const id = tkhd.data.getUint32(tkhd.body[0] ? 20 : 12);
            const mime = kind === 'vide' ? videoMime(codec, stsd) : 'mp4a.40.2';
            const empty = box('stbl', stsd.raw, box('stts', words(0, 0)), box('stsc', words(0, 0)),
                box('stsz', words(0, 0, 0)), box('stco', words(0, 0)));
            const info = box('minf', (kind === 'vide' ? vmhd : smhd).raw, dinf.raw, empty);
            const init = box('trak', tkhd.raw, edts?.raw || words(), box('mdia', mdhd.raw, hdlr.raw, info));
            const trex = box('trex', words(0, id, 1, 0, 0, 0));
            function run(start, end) {
                const first = kind === 'vide' ? start.first : start.first === 0 ? 0 : sampleAt(start.offset);
                const last = !end ? count : kind === 'vide' ? end.first : sampleAt(end.offset);
                if (last === first) return null;
                check(last > first && last <= count && last - first <= 65536);
                const chunks = selectChunks(tables, first, last, fixed, count);
                const entries = new Uint8Array((last - first) * 16);
                const data = view(entries);
                function fill(times, offset) {
                    const runs = view(times.trim(first, last));
                    let at = offset;
                    for (let i = 16; i < runs.byteLength; i += 8) {
                        const delta = runs.getUint32(i + 4);
                        for (let j = runs.getUint32(i); j > 0; j--, at += 16) data.setUint32(at, delta);
                    }
                }
                fill(decode, 0);
                if (composition) fill(composition, 12);
                let sync = 0;
                while (sync < syncCount && syncAt(sync) < first) sync++;
                for (let i = first; i < last; i++) {
                    const at = (i - first) * 16;
                    const key = !stss || (sync < syncCount && syncAt(sync) === i);
                    if (stss && key) sync++;
                    data.setUint32(at + 4, fixed || stsz.data.getUint32(12 + i * 4));
                    data.setUint32(at + 8, key ? 0x02000000 : 0x01010000);
                }
                const dts = decode.lookup(first);
                const header = box('traf', box('tfhd', words(0x020000, id)),
                    box('tfdt', words(0x01000000, Math.floor(dts / 4294967296), dts)),
                    box('trun', words(0x01000f01, last - first, 0), entries));
                return {header, chunks, dataOffset: header.length - entries.length - 4};
            }
            return {kind, init, trex, mime, run, keyframe};
        }
        return {kind, keyframe, cut, fragmented};
    }

    // Split the two boundary chunks at sample boundaries. Chunks on disk may
    // be interleaved, stored per track, or addressed by 64-bit file offsets.
    function selectChunks({stsc, stco, co64, stsz}, first, last, fixed, count) {
        const runs = table(stsc, 12);
        const offsets = co64 || stco;
        const width = co64 ? 8 : 4;
        const size = table(offsets, width);
        check(stsc.data.getUint32(8) === 1);
        function bytes(from, to) {
            if (fixed) return (to - from) * fixed;
            let n = 0;
            for (let i = from; i < to; i++) n += stsz.data.getUint32(12 + i * 4);
            return n;
        }
        const chunks = [];
        let sample = 0;
        for (let i = 0; i < runs; i++) {
            const pos = 8 + 12 * i;
            const begin = stsc.data.getUint32(pos) - 1;
            const per = stsc.data.getUint32(pos + 4);
            const stop = i + 1 < runs ? stsc.data.getUint32(pos + 12) - 1 : size;
            check(per && stop > begin && stop <= size && stsc.data.getUint32(pos + 8) === 1);
            const start = Math.max(begin, begin + Math.floor((first - sample) / per));
            for (let c = start; c < stop; c++) {
                const base = sample + (c - begin) * per;
                if (base >= last) break;
                const from = Math.max(first, base);
                const to = Math.min(last, base + per);
                const at = integer(offsets.data, 8 + c * width, !!co64) + bytes(base, from);
                const end = at + bytes(from, to);
                check(end > at && chunks.length < 250000);
                chunks.push({start: at, end, count: to - from});
            }
            sample += (stop - begin) * per;
        }
        check(sample === count && chunks.length > 0);
        return chunks;
    }

    function chunkTables(chunks) {
        const runs = new Uint8Array(chunks.length * 12);
        const offsets = new Uint8Array(chunks.length * 4);
        const mapping = view(runs), positions = view(offsets);
        let n = 0;
        chunks.forEach((chunk, i) => {
            if (!i || chunks[i - 1].count !== chunk.count) {
                mapping.setUint32(n * 12, i + 1);
                mapping.setUint32(n * 12 + 4, chunk.count);
                mapping.setUint32(n * 12 + 8, 1);
                n++;
            }
            positions.setUint32(i * 4, chunk.position);
        });
        return [box('stsc', words(0, n), runs.subarray(0, n * 12)),
            box('stco', words(0, chunks.length), offsets)];
    }

    async function create({url, start, end, limit, signal, progress}) {
        check(Number.isSafeInteger(limit) && limit > 0 && start >= 0 && end > start);
        const file = reader(url, signal);
        const {ftyp, moov, media} = await file.index(limit);
        const movie = clock(moov.mvhd);
        const duration = movie.duration / movie.scale;
        check(end <= duration + 0.1);
        const tracks = moov.trak.map(trak => trackInfo(trak, movie.scale)).filter(Boolean);
        const video = tracks.filter(t => t.kind === 'vide');
        check(video.length === 1 && tracks.length <= 2);
        const {first, offset} = video[0].keyframe(start);
        const stop = Math.min(duration, end + 0.75);
        const ticks = Math.round((stop - offset) * movie.scale);
        const selected = tracks.map(track => track.cut(offset, stop, ticks, first));
        const chunks = selected.flatMap(t => t.chunks).sort((a, b) => a.start - b.start);
        // Coalesce neighbouring chunks so a typical interleaved clip requires
        // a single contiguous read. Skip the gaps between disjoint tracks.
        const ranges = [];
        let length = 0, previous;
        for (const chunk of chunks) {
            check(media.some(m => m.start <= chunk.start && chunk.end <= m.end));
            if (!previous || chunk.start > previous.end + 16384) {
                previous = {start: chunk.start, end: chunk.start, position: length};
                ranges.push(previous);
            }
            check(chunk.start >= previous.end && ranges.length <= 128);
            chunk.position = ftyp.length + 8 + previous.position + chunk.start - previous.start;
            length += chunk.end - previous.end;
            previous.end = chunk.end;
        }
        const metadata = box('moov', timed(moov.mvhd, ticks), ...selected.map(t => t.render()));
        const size = ftyp.length + 8 + length + metadata.length;
        if (size > Math.min(limit, 0xffffffff)) throw new RangeError('原片超过单画面缓存上限');
        const parts = [ftyp, words(8 + length, 0x6d646174)];
        let loaded = 0;
        for (const range of ranges) {
            for (let pos = range.start; pos < range.end;) {
                const bytes = await file.read(pos, Math.min(8 * MiB, range.end - pos));
                parts.push(new Blob([bytes]));
                pos += bytes.length;
                loaded += bytes.length;
                if (progress) progress(loaded, length);
            }
        }
        const blob = new Blob([...parts, metadata], {type: 'video/mp4'});
        check(blob.size === size);
        return {blob, offset, duration, start, end};
    }

    // Multiple native <video> elements can occupy all HTTP/1.1 connections
    // to Emby. Additional windows read bounded ranges and feed unchanged samples
    // to the browser as fragmented MP4. This never requests a server transcode.
    async function fragments(url, signal) {
        const file = reader(url, signal);
        const {ftyp, moov, media} = await file.index(MAX_INDEX);
        const movie = clock(moov.mvhd);
        const duration = movie.duration / movie.scale;
        const tracks = moov.trak.map(trak => trackInfo(trak, movie.scale)).filter(Boolean).map(t => t.fragmented());
        const video = tracks.filter(t => t.kind === 'vide');
        check(video.length === 1 && tracks.length <= 2);
        const mime = 'video/mp4; codecs="' + tracks.map(t => t.mime).join(',') + '"';
        const init = join(ftyp, box('moov', moov.mvhd.raw, ...tracks.map(t => t.init),
            box('mvex', ...tracks.map(t => t.trex))));
        let sequence = 0;
        async function read(start) {
            // Never split a GOP. Large gaps between sync samples are bounded
            // by the per-fragment size check, with native playback as fallback.
            let end = null;
            for (let time = start.offset + 4; time < duration; time += 4) {
                const point = video[0].keyframe(time);
                if (point.first > start.first && point.offset > start.offset) { end = point; break; }
                check(time - start.offset <= 60);
            }
            const runs = tracks.map(t => t.run(start, end)).filter(Boolean);
            let length = 0;
            const offset = 8 + 16 + runs.reduce((n, r) => n + r.header.length, 0) + 8;
            for (const run of runs) {
                view(run.header).setUint32(run.dataOffset, offset + length);
                for (const chunk of run.chunks) {
                    check(media.some(m => m.start <= chunk.start && chunk.end <= m.end));
                    chunk.position = offset + length;
                    length += chunk.end - chunk.start;
                }
            }
            check(length > 0 && length <= 32 * MiB);
            const output = new Uint8Array(offset + length);
            output.set(box('moof', box('mfhd', words(0, ++sequence)), ...runs.map(r => r.header)));
            output.set(words(length + 8, 0x6d646174), offset - 8);
            const chunks = runs.flatMap(r => r.chunks).sort((a, b) => a.start - b.start);
            for (let i = 0, requests = 0; i < chunks.length;) {
                let last = i;
                const base = chunks[i].start;
                while (last + 1 < chunks.length && chunks[last + 1].start <= chunks[last].end + 16384 &&
                    chunks[last + 1].end - base <= 2 * MiB) last++;
                check(++requests <= 128);
                const bytes = await file.read(base, chunks[last].end - base);
                while (i <= last) {
                    const chunk = chunks[i++];
                    output.set(bytes.subarray(chunk.start - base, chunk.end - base), chunk.position);
                }
            }
            return {bytes: output, end};
        }
        return {init, duration, mime, seek: video[0].keyframe, read};
    }

    // Keep one request in flight per pane. A seek outside the current buffer
    // discards stale bytes and restarts at the preceding keyframe.
    function stream(video, url, start, fallback) {
        const source = new MediaSource();
        const objectUrl = URL.createObjectURL(source);
        const controller = new AbortController();
        const {signal} = controller;
        let index, buffer, cursor, loading = false, seek = start, initialized = false;
        function fail() {
            if (!signal.aborted) fallback();
        }
        function onSeeking() {
            if (!buffer) return;
            const t = video.currentTime;
            for (let i = 0; i < buffer.buffered.length; i++) {
                if (t >= buffer.buffered.start(i) && t < buffer.buffered.end(i)) return;
            }
            seek = t;
            pump();
        }
        async function pump() {
            if (!buffer || loading || buffer.updating || signal.aborted || source.readyState === 'closed') return;
            try {
                if (!initialized) {
                    source.duration = index.duration;
                    initialized = true;
                }
                const ranges = buffer.buffered;
                if (seek != null) {
                    if (ranges.length) {
                        buffer.remove(0, Math.max(index.duration, ranges.end(ranges.length - 1)) + 1);
                        return;
                    }
                    cursor = index.seek(Math.min(seek, index.duration));
                    seek = null;
                }
                if (!cursor) {
                    if (source.readyState === 'open') source.endOfStream();
                    return;
                }
                if (ranges.length && video.currentTime > ranges.start(0) + 24) {
                    buffer.remove(0, video.currentTime - 16);
                    return;
                }
                if (ranges.length && ranges.end(ranges.length - 1) >= video.currentTime + 10) return;
                loading = true;
                const part = await index.read(cursor);
                loading = false;
                if (signal.aborted) return;
                if (seek != null) return pump();
                cursor = part.end;
                buffer.appendBuffer(part.bytes);
            } catch (_) { fail(); }
        }
        source.addEventListener('sourceopen', async () => {
            try {
                index = await fragments(url, signal);
                if (signal.aborted) return;
                buffer = source.addSourceBuffer(index.mime);
                buffer.addEventListener('error', fail, {signal});
                buffer.addEventListener('updateend', pump, {signal});
                video.addEventListener('seeking', onSeeking, {signal});
                video.addEventListener('timeupdate', pump, {signal});
                buffer.appendBuffer(index.init);
            } catch (_) { fail(); }
        }, {once: true, signal});
        return {
            url: objectUrl, fail,
            destroy() {
                controller.abort();
                URL.revokeObjectURL(objectUrl);
            }
        };
    }

    return {create, fragments, stream};
})();

;
(function (web, chrome) {
    'use strict';

    // Keep the extension API local. Chrome on mobile may expose window.chrome
    // without any extension APIs, and the userscript supplies its own shim.
    if (web) {
        chrome = window.EmbyMultiWindowPlatform;
    }
    var MAX_SLOTS = 4;
    var PROGRESS_INTERVAL_MS = 10000;
    var DEFAULT_CONTROLS_IDLE_MS = 2500;
    var MIN_CONTROLS_IDLE_MS = 500;
    var MAX_CONTROLS_IDLE_MS = 30000;
    var CLIP_CACHE_GUARD_SECONDS = 30;
    var CLIP_CACHE_MAX_GUARD_SECONDS = 60;
    var CLIP_READY_TIMEOUT_MS = 12000;
    var LOOP_SEEK_TIMEOUT_MS = 5000;
    var MSE_TARGET_BUFFER_BYTES = 48 * 1024 * 1024;
    var DIAGNOSTIC_ENDPOINT = 'http://127.0.0.1:47831/v1/logs';
    var DIAGNOSTIC_FLUSH_MS = 250;
    var DIAGNOSTIC_REQUEST_TIMEOUT_MS = 3000;
    var DIAGNOSTIC_RETRY_MS = 5000;
    var DIAGNOSTIC_MAX_QUEUE = 1000;
    var PENDING_PREFIX = 'embyMultiWindow.pending.';
    var DEFAULT_MEDIA_CACHE_LIMIT_MB = web ? 512 : 4096;
    var MIN_MEDIA_CACHE_LIMIT_MB = web ? 32 : 256;
    var MAX_MEDIA_CACHE_LIMIT_MB = 16384;
    var MEDIA_CACHE_LIMIT_VERSION = 2;
    var stage = document.getElementById('stage');
    var grid = document.getElementById('grid');
    var empty = document.getElementById('empty');
    var toast = document.getElementById('toast');
    var newWindowButton = document.getElementById('newWindow');
    var fullscreenButton = document.getElementById('fullscreen');
    var windowTools = document.getElementById('windowTools');
    // Keep the toolbar out of the picture until a mouse approaches the top.
    stage.classList.toggle('toolbar-away', !!window.matchMedia?.('(pointer: fine)').matches);
    var fullscreenDisplay = window.matchMedia && window.matchMedia('(display-mode: fullscreen)');
    var layoutControl = document.getElementById('layoutControl');
    var layoutMode = document.getElementById('layoutMode');
    var touchPlayer = web || !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    stage.classList.toggle('touch-player', touchPlayer);
    var slots = new Map();
    var encodingStops = new WeakMap();
    var playerWindowIdPromise = !web && chrome.windows.getCurrent().then(function (windowInfo) {
        return windowInfo.id;
    });
    var dragState = null;
    var diagnosticSessionId = (crypto.randomUUID ?
        crypto.randomUUID() : Date.now().toString(36) +
        Math.random().toString(36).slice(2));
    var diagnosticQueue = [];
    var diagnosticFlushTimer = null;
    var diagnosticRetryAt = 0;
    var diagnosticFlushInFlight = false;
    var diagnosticFetch = fetch;

    function diagnosticSafeUrl(value) {
        if (!value) {
            return '';
        }
        try {
            var url = new URL(String(value), location.href);
            [
                'api_key',
                'X-Emby-Token',
                'token',
                'auth',
                'Authorization'
            ].forEach(function (name) {
                if (url.searchParams.has(name)) {
                    url.searchParams.set(name, '[redacted]');
                }
            });
            return url.href;
        } catch (error) {
            return String(value).replace(
                /((?:api_key|token|auth)=)[^&\s]+/ig,
                '$1[redacted]'
            );
        }
    }

    function diagnosticError(error) {
        if (!error) {
            return null;
        }
        return {
            name: error.name || '',
            message: error.message || String(error),
            stack: error.stack ? String(error.stack).slice(0, 4000) : ''
        };
    }

    function diagnosticFragment(fragment) {
        if (!fragment) {
            return null;
        }
        return {
            sn: fragment.sn,
            level: fragment.level,
            type: fragment.type || '',
            start: Number.isFinite(Number(fragment.start)) ?
                Number(Number(fragment.start).toFixed(3)) : null,
            duration: Number.isFinite(Number(fragment.duration)) ?
                Number(Number(fragment.duration).toFixed(3)) : null,
            url: diagnosticSafeUrl(fragment.url)
        };
    }

    function diagnosticRanges(ranges) {
        var result = [];
        if (!ranges) {
            return result;
        }
        for (var index = 0; index < ranges.length && index < 12; index += 1) {
            try {
                result.push([
                    Number(ranges.start(index).toFixed(3)),
                    Number(ranges.end(index).toFixed(3))
                ]);
            } catch (error) {
                break;
            }
        }
        return result;
    }

    function diagnosticSlotState(slot) {
        var video = slot && slot.video;
        var quality = null;
        try {
            quality = video && video.getVideoPlaybackQuality ?
                video.getVideoPlaybackQuality() : null;
        } catch (error) {}
        var hls = slot && slot.hls;
        var controller = hls && hls.streamController;
        var fragment = controller && controller.fragCurrent;
        return {
            slotId: slot && slot.id || '',
            itemId: slot && slot.item && slot.item.Id || '',
            itemName: slot && slot.item &&
                (slot.item.Name || slot.item.OriginalTitle) || '',
            currentTime: video ? Number((video.currentTime || 0).toFixed(3)) : 0,
            duration: video && Number.isFinite(video.duration) ?
                Number(video.duration.toFixed(3)) : null,
            paused: video ? !!video.paused : null,
            seeking: video ? !!video.seeking : null,
            readyState: video ? video.readyState : null,
            networkState: video ? video.networkState : null,
            buffered: diagnosticRanges(video && video.buffered),
            seekable: diagnosticRanges(video && video.seekable),
            videoWidth: video ? video.videoWidth : 0,
            videoHeight: video ? video.videoHeight : 0,
            totalFrames: quality ? quality.totalVideoFrames : null,
            droppedFrames: quality ? quality.droppedVideoFrames : null,
            hlsVersion: Hls && Hls.version || '',
            hlsState: controller && controller.state || '',
            hlsLoading: hls ? !!hls.loadingEnabled : null,
            hlsBuffering: hls ? !!hls.bufferingEnabled : null,
            fragment: diagnosticFragment(fragment),
            cacheReady: !!(slot && slot.clipCacheReady),
            cacheLoading: !!(slot && slot.clipCacheLoading),
            cacheBytes: slot && slot.mediaCacheBytes || 0,
            cacheEntries: slot && slot.mediaCache ?
                slot.mediaCache.size : 0,
            cacheHits: slot && slot.cacheHits || 0,
            cacheNetworkLoads: slot && slot.cacheNetworkLoads || 0,
            lastCacheHitAgeMs: slot && slot.lastCacheHitAt ?
                Math.round(performance.now() - slot.lastCacheHitAt) : null,
            activeSegment: slot && slot.activeSegment ? {
                id: slot.activeSegment.id,
                name: slot.activeSegment.name,
                startMs: slot.activeSegment.startMs,
                endMs: slot.activeSegment.endMs
            } : null,
            playbackPhase: slot && slot.playbackPhase || '',
            lastHlsError: slot && slot.lastHlsError || null
        };
    }

    function scheduleDiagnosticFlush(delay) {
        if (diagnosticFlushTimer) {
            return;
        }
        diagnosticFlushTimer = setTimeout(function () {
            diagnosticFlushTimer = null;
            flushDiagnosticLogs();
        }, delay == null ? DIAGNOSTIC_FLUSH_MS : delay);
    }

    function diagnosticLog(eventName, data, level) {
        // The desktop diagnostic collector belongs to the extension only.
        if (web) { return; }
        diagnosticQueue.push({
            timestamp: new Date().toISOString(),
            sessionId: diagnosticSessionId,
            page: location.href,
            level: level || 'info',
            event: eventName,
            data: data || {}
        });
        if (diagnosticQueue.length > DIAGNOSTIC_MAX_QUEUE) {
            diagnosticQueue.splice(
                0,
                diagnosticQueue.length - DIAGNOSTIC_MAX_QUEUE
            );
        }
        scheduleDiagnosticFlush();
    }

    function diagnosticHlsEvent(slot, eventName, data, level) {
        if (web) { return; }
        var stats = data && data.stats;
        diagnosticLog(eventName, {
            fragment: diagnosticFragment(data && data.frag),
            part: data && data.part ? {
                index: data.part.index,
                start: data.part.start,
                duration: data.part.duration
            } : null,
            details: String(data && data.details || ''),
            type: String(data && data.type || ''),
            parent: String(data && data.parent || ''),
            fatal: !!(data && data.fatal),
            reason: String(data && data.reason || ''),
            bytes: data && data.payload && data.payload.byteLength ||
                data && data.data && data.data.byteLength ||
                stats && (stats.loaded || stats.total) || 0,
            stats: stats ? {
                loaded: stats.loaded || 0,
                total: stats.total || 0,
                loadingStart: stats.loading && stats.loading.start || 0,
                loadingFirst: stats.loading && stats.loading.first || 0,
                loadingEnd: stats.loading && stats.loading.end || 0,
                parsingStart: stats.parsing && stats.parsing.start || 0,
                parsingEnd: stats.parsing && stats.parsing.end || 0,
                bufferingStart: stats.buffering && stats.buffering.start || 0,
                bufferingEnd: stats.buffering && stats.buffering.end || 0
            } : null,
            error: diagnosticError(data && data.error),
            httpStatus: data && data.response && data.response.code ||
                data && data.networkDetails && data.networkDetails.status || null,
            state: diagnosticSlotState(slot)
        }, level);
    }

    function flushDiagnosticLogs() {
        if (!diagnosticQueue.length || diagnosticFlushInFlight) {
            return;
        }
        if (Date.now() < diagnosticRetryAt) {
            scheduleDiagnosticFlush(diagnosticRetryAt - Date.now());
            return;
        }
        // Chrome limits keepalive request bodies. Keep each batch small enough
        // to survive a window close while still preserving detailed snapshots.
        var batch = diagnosticQueue.splice(0, 20);
        diagnosticFlushInFlight = true;
        var requestController = new AbortController();
        var requestTimer = setTimeout(function () {
            requestController.abort();
        }, DIAGNOSTIC_REQUEST_TIMEOUT_MS);
        diagnosticFetch(DIAGNOSTIC_ENDPOINT, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(batch),
            cache: 'no-store',
            credentials: 'omit',
            keepalive: true,
            signal: requestController.signal
        }).then(function (response) {
            if (!response.ok) {
                throw new Error('diagnostic collector HTTP ' + response.status);
            }
            diagnosticRetryAt = 0;
        }).catch(function () {
            diagnosticQueue = batch.concat(diagnosticQueue).slice(
                -DIAGNOSTIC_MAX_QUEUE
            );
            diagnosticRetryAt = Date.now() + DIAGNOSTIC_RETRY_MS;
        }).finally(function () {
            clearTimeout(requestTimer);
            diagnosticFlushInFlight = false;
            if (diagnosticQueue.length) {
                scheduleDiagnosticFlush(
                    diagnosticRetryAt ?
                        Math.max(0, diagnosticRetryAt - Date.now()) :
                        DIAGNOSTIC_FLUSH_MS
                );
            }
        });
    }

    function flushDiagnosticLogsOnPageHide() {
        if (!diagnosticQueue.length || !navigator.sendBeacon) {
            flushDiagnosticLogs();
            return;
        }
        while (diagnosticQueue.length) {
            var batch = diagnosticQueue.splice(0, 20);
            var accepted = navigator.sendBeacon(
                DIAGNOSTIC_ENDPOINT,
                new Blob([JSON.stringify(batch)], {type: 'text/plain;charset=UTF-8'})
            );
            if (!accepted) {
                diagnosticQueue = batch.concat(diagnosticQueue).slice(
                    -DIAGNOSTIC_MAX_QUEUE
                );
                break;
            }
        }
    }
    diagnosticLog('player-start', {
        extensionVersion: !web && chrome.runtime.getManifest ?
            chrome.runtime.getManifest().version : '',
        hlsVersion: Hls && Hls.version || '',
        userAgent: navigator.userAgent
    });
    var draining = false;
    var drainAgain = false;
    var controlsTimer = null;
    var sliderPointers = new Map();
    var keyboardControl = null;
    var toastTimer = null;
    var settingsReadyPromise = null;
    var settings = {
        previewWidth: 280,
        controlsIdleMs: DEFAULT_CONTROLS_IDLE_MS,
        playerLayout: 'auto',
        defaultMuted: touchPlayer,
        mediaCacheMode: 'memory',
        mediaCacheLimitMb: DEFAULT_MEDIA_CACHE_LIMIT_MB
    };

    function clampMediaCacheLimit(value) {
        return Math.max(MIN_MEDIA_CACHE_LIMIT_MB,
            Math.min(MAX_MEDIA_CACHE_LIMIT_MB,
                Number(value) || DEFAULT_MEDIA_CACHE_LIMIT_MB));
    }

    function clampControlsIdleMs(seconds) {
        var milliseconds = Number(seconds) * 1000;
        if (!Number.isFinite(milliseconds)) {
            milliseconds = DEFAULT_CONTROLS_IDLE_MS;
        }
        return Math.max(
            MIN_CONTROLS_IDLE_MS,
            Math.min(
                MAX_CONTROLS_IDLE_MS,
                Math.round(milliseconds / 500) * 500
            )
        );
    }

    function showToast(message, duration) {
        toast.textContent = message;
        toast.classList.add('visible');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () {
            toast.classList.remove('visible');
        }, duration || 3600);
    }

    function formatTime(seconds) {
        seconds = Math.max(0, Math.floor(Number(seconds) || 0));
        var hours = Math.floor(seconds / 3600);
        var minutes = Math.floor(seconds % 3600 / 60);
        var secs = seconds % 60;
        return (hours ? hours + ':' + String(minutes).padStart(2, '0') : String(minutes)) +
            ':' + String(secs).padStart(2, '0');
    }

    function setPlaybackStatus(slot, phase, message) {
        if (!slot || !slot.status) {
            return;
        }
        clearTimeout(slot.statusHideTimer);
        slot.statusHideTimer = null;
        slot.playbackPhase = phase || '';
        slot.status.hidden = false;
        slot.status.textContent = message || '';
        if (slot.status.dataset) {
            slot.status.dataset.phase = slot.playbackPhase;
        }
    }

    function showTransientPlaybackStatus(slot, phase, message, duration) {
        setPlaybackStatus(slot, phase, message);
        slot.statusHideTimer = setTimeout(function () {
            if (slot.playbackPhase !== phase) {
                return;
            }
            slot.status.hidden = true;
            slot.playbackPhase = '';
            if (slot.status.dataset) {
                slot.status.dataset.phase = '';
            }
            slot.statusHideTimer = null;
        }, duration || 1800);
    }

    function bufferedRangeAt(video, seconds) {
        var ranges = video && video.buffered;
        if (!ranges || !Number.isFinite(seconds)) {
            return null;
        }
        for (var index = 0; index < ranges.length; index += 1) {
            var start = ranges.start(index);
            var end = ranges.end(index);
            if (seconds >= start - 0.05 && seconds < end - 0.05) {
                return {
                    start: start,
                    end: end,
                    ahead: Math.max(0, end - seconds)
                };
            }
        }
        return null;
    }

    function clipBufferSettings(slot) {
        var segment = slot && slot.activeSegment;
        var duration = segment ?
            Math.max(1, (segment.endMs - segment.startMs) / 1000) : 12;
        var source = slot && slot.mediaSource || {};
        var streamBitrate = (source.MediaStreams || []).reduce(function (
            total,
            stream
        ) {
            return total + (Number(stream.BitRate) || 0);
        }, 0);
        var bitrate = Number(source.Bitrate) || streamBitrate;
        var durationTarget = Math.min(20, Math.max(12, duration + 3));
        var byteTargetSeconds = bitrate > 0 ?
            MSE_TARGET_BUFFER_BYTES * 8 / bitrate : durationTarget;
        var forward = Math.max(6, Math.min(durationTarget, byteTargetSeconds));
        var back = Math.max(3, Math.min(8, forward / 2));
        return {
            maxBufferLength: forward,
            maxMaxBufferLength: Math.min(26, Math.max(12, forward + 6)),
            backBufferLength: back,
            maxBufferSize: MSE_TARGET_BUFFER_BYTES
        };
    }

    function createHlsConfig(slot, startPositionSeconds) {
        var hlsConfig = {
            manifestLoadingTimeOut: 20000,
            debug: false,
            testBandwidth: false,
            // Keep TS demuxing and MP4 remuxing off the playback/UI thread.
            // The worker is packaged with the extension, so it does not
            // depend on a blob URL or remote code.
            enableWorker: true,
            workerPath: chrome.runtime.getURL('hls.worker.js'),
            loader: slot.mediaCacheEnabled ?
                createMemoryLoaderClass(slot) : Hls.DefaultConfig.loader,
            emeEnabled: false
        };
        if (Number.isFinite(Number(startPositionSeconds)) &&
            Number(startPositionSeconds) >= 0) {
            // Start on the selected clip instead of downloading from the
            // beginning and then aborting that request with a second seek.
            hlsConfig.startPosition = Number(startPositionSeconds);
        }
        if (slot.forceClipCache) {
            if (slot.clipOfflinePlaylist) {
                hlsConfig.timelineOffset = slot.clipOfflinePlaylist.start;
            }
            // The raw HLS fragments stay in our ArrayBuffer cache. MSE has a
            // separate Chrome quota, so size the decoded window by bitrate
            // and let evicted fragments be re-appended from memory.
            var bufferSettings = clipBufferSettings(slot);
            hlsConfig.maxBufferLength = bufferSettings.maxBufferLength;
            hlsConfig.maxMaxBufferLength =
                bufferSettings.maxMaxBufferLength;
            hlsConfig.backBufferLength =
                bufferSettings.backBufferLength;
            hlsConfig.maxBufferSize = bufferSettings.maxBufferSize;
        } else {
            // Bound read-ahead for ordinary multi-pane HLS. Keep the back buffer for
            // online loops so short repeats don't seek back to the server.
            hlsConfig.maxBufferLength = 15;
            hlsConfig.maxMaxBufferLength = 30;
            hlsConfig.maxBufferSize = MSE_TARGET_BUFFER_BYTES;
        }
        return hlsConfig;
    }

    function releaseMediaCache(slot) {
        if (slot.originalClip) {
            URL.revokeObjectURL(slot.originalClip.url);
            slot.originalClip = null;
        }
        slot.mediaCacheEnabled = false;
        if (slot.mediaCache) {
            slot.mediaCache.clear();
        }
        if (slot.mediaCacheInflight) {
            slot.mediaCacheInflight.clear();
        }
        slot.mediaCacheBytes = 0;
        slot.clipCacheBytes = 0;
        slot.clipCacheReady = false;
        slot.clipCacheProtectedKeys = null;
        slot.clipCacheWindow = null;
        slot.clipOfflinePlaylist = null;
        slot.lastHlsError = null;
    }

    function cancelLoopSeek(slot) {
        clearTimeout(slot.loopSeekTimer);
        slot.loopSeekTimer = null;
        slot.loopSeeking = false;
    }

    function removeMediaCacheEntry(slot, key) {
        var entry = slot.mediaCache && slot.mediaCache.get(key);
        if (!entry) {
            return;
        }
        slot.mediaCache.delete(key);
        slot.mediaCacheBytes -= entry.size || 0;
    }

    function trimMediaCache(slot, protectedKeys) {
        if (!slot.mediaCache) {
            return false;
        }
        while (slot.mediaCacheBytes > slot.mediaCacheLimitBytes &&
            slot.mediaCache.size) {
            var removableKey = Array.from(slot.mediaCache.keys()).find(function (key) {
                return !protectedKeys || !protectedKeys.has(key);
            });
            if (!removableKey) {
                return false;
            }
            removeMediaCacheEntry(slot, removableKey);
        }
        return slot.mediaCacheBytes <= slot.mediaCacheLimitBytes;
    }

    function canonicalMediaUrl(value) {
        try {
            var parsed = new URL(String(value || ''), location.href);
            parsed.hash = '';
            Array.from(parsed.searchParams.keys()).forEach(function (name) {
                if (['api_key', 'deviceid', 'mediasourceid', 'x-emby-token']
                    .includes(name.toLowerCase())) {
                    parsed.searchParams.delete(name);
                }
            });
            var sorted = Array.from(parsed.searchParams.entries())
                .sort(function (first, second) {
                    return first[0].localeCompare(second[0]) ||
                        first[1].localeCompare(second[1]);
                });
            parsed.search = '';
            sorted.forEach(function (entry) {
                parsed.searchParams.append(entry[0], entry[1]);
            });
            return parsed.href;
        } catch (error) {
            return String(value || '');
        }
    }

    function mediaCacheKey(context) {
        return canonicalMediaUrl(context.url) + '|bytes=' +
            (Number(context.rangeStart) || 0) + '-' +
            (Number(context.rangeEnd) || 0);
    }

    function fragmentMetadata(fragment, url) {
        var start = Number(fragment && fragment.start);
        var duration = Number(fragment && fragment.duration);
        start = Number.isFinite(start) ? start : 0;
        duration = Number.isFinite(duration) && duration > 0 ? duration : 0;
        return {
            url: url,
            start: start,
            duration: duration,
            end: start + duration
        };
    }

    function putMediaCache(slot, key, data, metadata, protectedKeys) {
        if (!slot.mediaCache || !(data instanceof ArrayBuffer)) {
            return false;
        }
        var previous = slot.mediaCache.get(key);
        if (previous) {
            removeMediaCacheEntry(slot, key);
        }
        var size = data.byteLength;
        if (!size || size > slot.mediaCacheLimitBytes) {
            if (previous) {
                slot.mediaCache.set(key, previous);
                slot.mediaCacheBytes += previous.size || 0;
            }
            return false;
        }
        // This is the immutable cache master. The HLS loader returns a copy
        // because the transmuxing worker transfers and detaches its input.
        slot.mediaCache.set(key, Object.assign({
            data: data,
            size: size
        }, metadata || {}));
        slot.mediaCacheBytes += size;
        if (!trimMediaCache(slot, protectedKeys)) {
            removeMediaCacheEntry(slot, key);
            if (previous) {
                slot.mediaCache.set(key, previous);
                slot.mediaCacheBytes += previous.size || 0;
            }
            return false;
        }
        return true;
    }

    function shouldCacheLoaderContext(slot, context) {
        return slot.mediaCacheEnabled &&
            context &&
            context.responseType === 'arraybuffer';
    }

    function createMemoryLoaderClass(slot) {
        var BaseLoader = Hls.DefaultConfig.loader;
        return function () {
            function MemoryLoader(config) {
                this.inner = new BaseLoader(config);
                this.stats = this.inner.stats;
                this.context = null;
                this.callbacks = null;
                this.cacheHit = false;
            }

            MemoryLoader.prototype.load = function (context, config, callbacks) {
                var loader = this;
                this.context = context;
                this.callbacks = callbacks;
                var offline = slot.mediaCacheEnabled && slot.clipOfflinePlaylist;
                if (offline && context.responseType === 'text' &&
                    canonicalMediaUrl(context.url) === canonicalMediaUrl(offline.url)) {
                    this.cacheHit = true;
                    var now = performance.now();
                    this.stats.loading.start = now;
                    this.stats.loading.first = now;
                    this.stats.loading.end = now;
                    this.stats.loaded = this.stats.total = offline.text.length;
                    queueMicrotask(function () {
                        if (loader.callbacks && !loader.stats.aborted) {
                            callbacks.onSuccess({url: context.url, data: offline.text, code: 200},
                                loader.stats, context, null);
                        }
                    });
                    return;
                }
                if (!shouldCacheLoaderContext(slot, context)) {
                    if (offline) {
                        failOfflineLoad(slot, loader, context, callbacks);
                        return;
                    }
                    this.inner.load(context, config, callbacks);
                    return;
                }
                var key = mediaCacheKey(context);
                var cached = slot.mediaCache.get(key);
                if (cached) {
                    slot.mediaCache.delete(key);
                    slot.mediaCache.set(key, cached);
                    this.cacheHit = true;
                    slot.cacheHits = (slot.cacheHits || 0) + 1;
                    slot.lastCacheHitAt = performance.now();
                    slot.lastCacheHitKey = key;
                    slot.lastCacheHitBytes = cached.size;
                    var now = performance.now();
                    this.stats.loading.start = now;
                    this.stats.loading.first = now;
                    this.stats.loading.end = now;
                    this.stats.loaded = cached.size;
                    this.stats.total = cached.size;
                    diagnosticLog('cache-hit', {
                        state: diagnosticSlotState(slot),
                        url: diagnosticSafeUrl(context.url),
                        rangeStart: Number(context.rangeStart) || 0,
                        rangeEnd: Number(context.rangeEnd) || 0,
                        bytes: cached.size
                    });
                    queueMicrotask(function () {
                        if (!loader.callbacks || loader.stats.aborted) {
                            return;
                        }
                        callbacks.onSuccess({
                            url: context.url,
                            // Give every HLS.js load its own buffer. Some
                            // demux/decode paths may retain or transfer the
                            // supplied ArrayBuffer; reusing the cache's master
                            // instance can leave later loops undecodable.
                            data: cached.data.slice(0),
                            code: 200
                        }, loader.stats, context, null);
                    });
                    return;
                }
                if (offline || slot.clipCacheReady) {
                    var missedUrl = canonicalMediaUrl(context.url);
                    slot.status.hidden = false;
                    slot.status.textContent = '内存缓存未命中：' +
                        missedUrl.replace(/^https?:\/\/[^/]+/i, '');
                    console.warn(
                        '[Emby Multi Window] clip cache miss after encoding stop:',
                        key
                    );
                    diagnosticLog('cache-miss-after-encoding-stop', {
                        state: diagnosticSlotState(slot),
                        url: diagnosticSafeUrl(context.url),
                        rangeStart: Number(context.rangeStart) || 0,
                        rangeEnd: Number(context.rangeEnd) || 0
                    }, 'error');
                    failOfflineLoad(slot, loader, context, callbacks);
                    return;
                }
                var wrappedCallbacks = Object.assign({}, callbacks, {
                    onSuccess: function (response, stats, loadedContext, networkDetails) {
                        var data = response && response.data;
                        if (slot.mediaCacheEnabled &&
                            data instanceof ArrayBuffer && data.byteLength &&
                            data.byteLength <= slot.mediaCacheLimitBytes) {
                            putMediaCache(
                                slot,
                                key,
                                // HLS.js transfers response.data to its Worker.
                                // Keep a separate, non-detached cache master.
                                data.slice(0),
                                fragmentMetadata(context.frag, context.url),
                                slot.clipCacheProtectedKeys
                            );
                        }
                        slot.cacheNetworkLoads = (slot.cacheNetworkLoads || 0) + 1;
                        diagnosticLog('cache-network-load', {
                            state: diagnosticSlotState(slot),
                            url: diagnosticSafeUrl(context.url),
                            rangeStart: Number(context.rangeStart) || 0,
                            rangeEnd: Number(context.rangeEnd) || 0,
                            bytes: data instanceof ArrayBuffer ?
                                data.byteLength : 0
                        });
                        callbacks.onSuccess(response, stats, loadedContext, networkDetails);
                    }
                });
                this.inner.load(context, config, wrappedCallbacks);
            };
            MemoryLoader.prototype.abort = function () {
                if (this.cacheHit) {
                    this.stats.aborted = true;
                    if (this.callbacks && this.callbacks.onAbort) {
                        this.callbacks.onAbort(this.stats, this.context, null);
                    }
                } else {
                    this.inner.abort();
                }
            };
            MemoryLoader.prototype.destroy = function () {
                this.callbacks = null;
                this.context = null;
                if (this.inner) {
                    this.inner.destroy();
                }
                this.inner = null;
            };
            MemoryLoader.prototype.getCacheAge = function () {
                return this.cacheHit ? 0 :
                    (this.inner.getCacheAge ? this.inner.getCacheAge() : null);
            };
            MemoryLoader.prototype.getResponseHeader = function (name) {
                return this.inner.getResponseHeader ?
                    this.inner.getResponseHeader(name) : null;
            };
            return MemoryLoader;
        }();
    }

    function failOfflineLoad(slot, loader, context, callbacks) {
        // An offline resource set must never silently restart a stopped encoder.
        loader.cacheHit = true;
        queueMicrotask(function () {
            if (!loader.callbacks || loader.stats.aborted) {
                return;
            }
            callbacks.onError({code: 0, text: '本地片段资源缺失'}, context, null, loader.stats);
            if (slot.clipCacheReady && !slot.recoveringCache && !slot.stopped) {
                slot.recoveringCache = true;
                restoreOnlinePlayback(slot, '内存资源缺失 · 正在恢复在线播放…')
                    .catch(function (error) {
                        setPlaybackStatus(slot, 'cache-recovery-failed', error.message);
                    }).finally(function () { slot.recoveringCache = false; });
            }
        });
    }

    if (new URLSearchParams(location.search).has('cacheTest') && !web) {
        window.__embyMultiWindowCacheTest = {
            createLoaderClass: createMemoryLoaderClass,
            release: releaseMediaCache,
            put: putMediaCache,
            plan: clipFragmentPlan,
            playbackFragment: clipPlaybackFragment,
            planWindow: clipCacheWindow,
            planCoversWindow: planCoversWindow,
            createCacheStream: createClipCacheStream,
            planStream: waitForClipFragmentPlan,
            fetchFragment: fetchClipFragment,
            cacheSegment: cacheActiveSegment,
            shouldUseHlsJs: shouldUseHlsJs,
            cacheKey: mediaCacheKey,
            parsePlaylist: parseMediaPlaylist,
            offlinePlaylist: createOfflinePlaylist,
            dependencies: clipPlanDependencies,
            restoreOnline: restoreOnlinePlayback,
            addPayload: addPayload,
            getSlots: function () { return Array.from(slots.values()); },
            bufferedRangeAt: bufferedRangeAt,
            bufferSettings: clipBufferSettings,
            hlsConfig: createHlsConfig,
            attachStream: attachStream,
            waitPlaybackReady: waitForClipPlaybackReady,
            restartLoop: restartSegmentLoop,
            finishLoopSeek: finishSegmentLoopSeek,
            transientStatus: showTransientPlaybackStatus,
            diagnosticState: diagnosticSlotState,
            diagnosticUrl: diagnosticSafeUrl
        };
    }

    function displayName(item) {
        var parts = [];
        if (item.SeriesName) {
            parts.push(item.SeriesName);
        }
        if (item.ParentIndexNumber != null && item.IndexNumber != null) {
            parts.push('S' + String(item.ParentIndexNumber).padStart(2, '0') +
                'E' + String(item.IndexNumber).padStart(2, '0'));
        }
        if (item.Name && !parts.includes(item.Name)) {
            parts.push(item.Name);
        }
        return parts.join(' · ') || item.Name || item.Id || '未知视频';
    }

    function normalizeSegment(segment, index) {
        return {
            id: String(segment.id || segment.Id || index + 1),
            name: segment.name || segment.Name || ('片段 ' + (index + 1)),
            startMs: Math.max(0, Number(segment.startMs != null ? segment.startMs : segment.StartMs) || 0),
            endMs: Math.max(0, Number(segment.endMs != null ? segment.endMs : segment.EndMs) || 0),
            order: Number(segment.order != null ? segment.order : segment.Order) || index + 1
        };
    }

    function postJson(url, body, keepalive) {
        return fetch(url, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(body),
            keepalive: !!keepalive
        }).then(function (response) {
            if (!response.ok) {
                throw new Error('HTTP ' + response.status);
            }
        });
    }

    function playbackReport(slot, eventName) {
        var video = slot.video;
        return {
            ItemId: slot.item.Id,
            MediaSourceId: slot.mediaSource.Id,
            PlaySessionId: slot.stream.playSessionId,
            PositionTicks: Math.max(0, Math.round(sourceTime(slot) * 10000000)),
            IsPaused: video.paused,
            IsMuted: video.muted,
            VolumeLevel: Math.round((video.volume == null ? 1 : video.volume) * 100),
            CanSeek: Number.isFinite(video.duration) && video.duration > 0,
            PlayMethod: slot.stream.playMethod,
            AudioStreamIndex: slot.mediaSource.DefaultAudioStreamIndex,
            SubtitleStreamIndex: slot.mediaSource.DefaultSubtitleStreamIndex == null ?
                -1 : slot.mediaSource.DefaultSubtitleStreamIndex,
            EventName: eventName || undefined
        };
    }

    function reportStart(slot) {
        if (slot.startReported || slot.stopped) {
            return;
        }
        slot.startReported = true;
        postJson(slot.endpoints.reportStart, playbackReport(slot)).catch(function (error) {
            console.warn('[Emby Multi Window] start report failed', error);
        });
    }

    function reportProgress(slot, eventName) {
        if (!slot.startReported || slot.stopped) {
            return;
        }
        postJson(slot.endpoints.reportProgress, playbackReport(slot, eventName || 'timeupdate'))
            .catch(function (error) {
                console.warn('[Emby Multi Window] progress report failed', error);
            });
    }

    function reportStopped(slot, keepalive) {
        if (slot.stopped) {
            return Promise.resolve();
        }
        slot.stopped = true;
        clearInterval(slot.progressTimer);
        var requests = [];
        if (slot.startReported) {
            requests.push(postJson(
                slot.endpoints.reportStopped,
                playbackReport(slot),
                keepalive
            ).catch(function () {}));
        }
        requests.push(stopActiveEncoding(slot, slot.stream, keepalive).catch(function () {}));
        return Promise.allSettled(requests);
    }

    function seek(video, milliseconds) {
        var seconds = Math.max(0, Number(milliseconds) / 1000 || 0);
        try {
            if (typeof video.fastSeek === 'function') {
                video.fastSeek(seconds);
            } else {
                video.currentTime = seconds;
            }
        } catch (error) {
            video.currentTime = seconds;
        }
    }

    function seekExact(video, milliseconds) {
        video.currentTime = Math.max(0, Number(milliseconds) / 1000 || 0);
    }

    // Local MP4 time starts at the preceding keyframe. Keep UI, loop
    // boundaries, server progress and handoff on the original timeline.
    function sourceTime(slot, localTime) {
        if (slot.preparingClipAt != null) return slot.preparingClipAt / 1000;
        return (Number.isFinite(localTime) ? localTime : slot.video.currentTime || 0) +
            (slot.originalClip ? slot.originalClip.offset : 0);
    }

    function seekSource(slot, ms) {
        seekExact(slot.video, ms - (slot.originalClip ? slot.originalClip.offset * 1000 : 0));
    }

    function localClip(slot) {
        return slot.originalClip || slot.clipOfflinePlaylist;
    }

    function layoutPreference(value) {
        return value === 'grid' || value === 'column' ? value : 'auto';
    }

    function currentLayout() {
        // Keep the preference separate from the orientation of this window.
        return settings.playerLayout === 'auto' ?
            (window.innerHeight > window.innerWidth ? 'column' : 'grid') : settings.playerLayout;
    }

    function updateGrid() {
        var count = slots.size;
        var layout = currentLayout();
        empty.hidden = count > 0;
        if (layoutControl && layoutMode) {
            layoutControl.hidden = count < 2;
            layoutMode.value = settings.playerLayout;
            stage.classList.toggle('has-layout-control', count >= 2);
        }
        grid.setAttribute('data-layout', layout);
        var columns = layout === 'column' || count <= 1 ? 1 : 2;
        var rows = Math.max(1, Math.ceil(count / columns));
        grid.style.gridTemplateColumns = 'repeat(' + columns + ', minmax(0, 1fr))';
        grid.style.gridTemplateRows = 'repeat(' + rows + ', minmax(0, 1fr))';
        if (!web) { document.title = '\u200b'; }
    }

    function notifyPlayerChange() {
        if (web) {
            revealControls();
            window.dispatchEvent(new Event('multiwindowchange'));
        } else {
            // Share occupancy, never the playback URLs or authentication data.
            var panes = Array.from(slots.values(), function (slot) {
                return {requestId: slot.id, itemId: String(slot.item.Id), origin: new URL(slot.endpoints.reportStart, location.href).origin};
            });
            playerWindowIdPromise.then(function (id) {
                return chrome.storage.session.set({['embyMultiWindow.panes.' + id]: panes});
            }).catch(function () {});
        }
    }

    function canCacheHls() {
        return !!(Hls && Hls.isSupported());
    }

    function canCacheOriginal(slot) {
        if (typeof EmbyOriginalClip === 'undefined' || typeof Blob !== 'function' ||
            typeof URL.createObjectURL !== 'function') return false;
        if (!slot) return true;
        return !!(slot.directStream && !isHlsStream(slot.directStream) && !slot.directPlaybackFailed &&
            !slot.originalClipFailed && /^(mp4|mov|m4v)$/i.test(slot.mediaSource?.Container));
    }

    function canCache() {
        return canCacheOriginal() || canCacheHls();
    }

    function clearDragState() {
        grid.querySelectorAll('.dragging,.drop-before,.drop-after').forEach(function (element) {
            element.classList.remove('dragging', 'drop-before', 'drop-after');
        });
        dragState = null;
    }

    function moveTile(tile, before) {
        // Preserve a playing video when the browser implements atomic DOM moves.
        if (grid.moveBefore) {
            grid.moveBefore(tile, before);
        } else {
            grid.insertBefore(tile, before);
        }
        notifyPlayerChange();
    }

    function markDropTarget(target) {
        grid.querySelectorAll('.drop-before,.drop-after').forEach(function (element) {
            element.classList.remove('drop-before', 'drop-after');
        });
        dragState.target = target === dragState.tile ? null : target;
        if (dragState.target) {
            var tiles = Array.from(grid.querySelectorAll('.tile'));
            // Dragging the first of two videos over the second should swap them.
            dragState.after = tiles.indexOf(dragState.tile) < tiles.indexOf(target);
            target.classList.add(dragState.after ? 'drop-after' : 'drop-before');
        }
    }

    function bindTouchSort(handle, tile) {
        // Safari does not always dispatch dragover on another <video>. Capture
        // pointer events on the handle and hit-test the tile underneath.
        handle.style.touchAction = 'none';
        handle.addEventListener('pointerdown', function (event) {
            if (!event.isPrimary || event.button !== 0 || dragState || slots.size < 2) { return; }
            handle.setPointerCapture(event.pointerId);
            dragState = {tile: tile, pointerId: event.pointerId};
            tile.classList.add('dragging');
        });
        handle.addEventListener('pointermove', function (event) {
            if (!dragState || event.pointerId !== dragState.pointerId) { return; }
            var element = document.elementFromPoint(event.clientX, event.clientY);
            var target = element && element.closest('#grid > .tile');
            if (target !== dragState.target) { markDropTarget(target); }
        });
        // A native fling after sorting can swallow the next tap on a zoom button.
        handle.addEventListener('touchmove', function (event) {
            if (dragState && dragState.tile === tile && event.cancelable) event.preventDefault();
        }, {passive: false});
        handle.addEventListener('pointerup', function (event) {
            if (dragState && event.pointerId === dragState.pointerId) { commitDragState(); }
        });
        handle.addEventListener('lostpointercapture', function (event) {
            if (dragState && event.pointerId === dragState.pointerId) { clearDragState(); }
        });
    }

    function commitDragState() {
        if (!dragState || !dragState.target || dragState.tile === dragState.target) {
            clearDragState();
            return false;
        }
        moveTile(
            dragState.tile,
            dragState.after ? dragState.target.nextSibling : dragState.target
        );
        clearDragState();
        showToast('已调整画面顺序');
        return true;
    }

    function moveTileByKeyboard(tile, direction) {
        var tiles = Array.from(grid.querySelectorAll('.tile'));
        var index = tiles.indexOf(tile);
        var nextIndex = index + direction;
        if (index < 0 || nextIndex < 0 || nextIndex >= tiles.length) {
            return;
        }
        moveTile(tile, direction < 0 ? tiles[nextIndex] : tiles[nextIndex].nextSibling);
        showToast('已调整画面顺序');
    }

    function destroyLoaders(slot) {
        if (slot.rangePlayer) {
            slot.rangePlayer.destroy();
            slot.rangePlayer = null;
        }
        if (slot.cancelHlsAttach) {
            slot.cancelHlsAttach();
            slot.cancelHlsAttach = null;
        }
        if (slot.hls) {
            try {
                slot.hls.destroy();
            } catch (error) {}
            slot.hls = null;
            slot.hlsMemoryLoaderEnabled = false;
        }
    }

    function destroyMedia(slot) {
        clearInterval(slot.progressTimer);
        clearInterval(slot.diagnosticTimer);
        clearTimeout(slot.videoDecodeTimer);
        clearTimeout(slot.waitingTimer);
        clearTimeout(slot.statusHideTimer);
        if (slot.metadataController) slot.metadataController.abort();
        cancelSegmentBoundaryMonitor(slot);
        cancelLoopSeek(slot);
        cancelClipCache(slot, false);
        destroyLoaders(slot);
        releaseMediaCache(slot);
        try {
            slot.video.pause();
            slot.video.removeAttribute('src');
            slot.video.load();
        } catch (error) {}
    }

    function streamMatches(first, second) {
        return !!first && !!second &&
            (first === second || first.url === second.url);
    }

    function isHlsStream(stream) {
        return !!stream && (!!stream.isHls ||
            /\.m3u8(?:$|[?#])/i.test(String(stream.url || '')));
    }

    function shouldUseHlsJs(slot, stream) {
        return isHlsStream(stream) &&
            (slot.mediaCacheEnabled ||
                !(slot.video.canPlayType('application/vnd.apple.mpegurl') ||
                    (web && slot.video.canPlayType('application/x-mpegURL'))));
    }

    function labelNetworkPlayback(slot) {
        if (!slot.activeSegment) return;
        if (settings.mediaCacheMode === 'off') setSegmentCacheLabel(slot, '在线', '正在在线循环');
        else setSegmentCacheLabel(slot, '在线单次', '当前一遍播放结束后暂停，避免重复读取服务器');
    }

    function detachStream(slot, preserveClipCache) {
        if (!preserveClipCache) {
            cancelClipCache(slot, false);
            slot.forceClipCache = false;
            labelNetworkPlayback(slot);
        }
        clearTimeout(slot.videoDecodeTimer);
        clearTimeout(slot.waitingTimer);
        clearTimeout(slot.statusHideTimer);
        cancelLoopSeek(slot);
        destroyLoaders(slot);
        if (!preserveClipCache) {
            releaseMediaCache(slot);
        }
        try {
            slot.video.pause();
            slot.video.removeAttribute('src');
            slot.video.load();
        } catch (error) {}
    }

    function switchSlotStream(
        slot,
        targetStream,
        reason,
        automaticFallback,
        startPositionMs,
        preserveClipCache
    ) {
        if (!targetStream || slot.stopped || (slot.preparingClipAt == null && streamMatches(slot.stream, targetStream))) {
            return Promise.resolve(false);
        }
        var resumeMs = Number.isFinite(Number(startPositionMs)) ?
            Math.max(0, Number(startPositionMs)) :
            Math.max(0, sourceTime(slot) * 1000);
        var previousStream = slot.stream;
        slot.preparingClipAt = null;
        slot.switchingStream = true;
        slot.fallbackStarted = !!automaticFallback;
        slot.status.hidden = false;
        slot.status.textContent = reason || '正在切换播放方式…';
        detachStream(slot, preserveClipCache);
        // The old session has no consumer once detached. Waiting for the
        // next manifest would leak it on attach failure or rapid switching.
        if (previousStream && previousStream.playMethod === 'Transcode' &&
            previousStream.playSessionId !== targetStream.playSessionId) {
            stopActiveEncoding(slot, previousStream).catch(function () {});
        }
        // Opening a pane defaults to direct play. HLS memory caching is enabled
        // only for an explicitly selected clip or a manual cache-first switch.
        slot.mediaCacheEnabled = isHlsStream(targetStream) &&
            slot.forceClipCache;
        slot.stream = targetStream;
        slot.restartHls = false;
        slot.fallbackStream = streamMatches(targetStream, slot.directStream) ?
            slot.cacheStream : null;
        return attachStream(
            slot,
            targetStream,
            resumeMs / 1000
        ).then(function () {
            if (slot.stream !== targetStream || slot.stopped) return false;
            slot.switchingStream = false;
            return true;
        }).catch(function (error) {
            if (slot.stream !== targetStream || slot.stopped) return false;
            slot.switchingStream = false;
            setPlaybackStatus(slot, isHlsStream(targetStream) ? 'hls-fatal' : 'media-error',
                (error.message || '切换播放方式失败') + (web ? '，轻触重试' : ''));
            throw error;
        });
    }

    function switchToFallback(slot, reason) {
        if (slot.fallbackStarted || slot.stopped || isHlsStream(slot.stream)) {
            return Promise.resolve(false);
        }
        slot.directPlaybackFailed = true;
        // A previous clip session may already have been stopped.
        var fallbackStream = createClipCacheStream(slot, {start: slot.video.currentTime || 0}) ||
            slot.fallbackStream;
        if (!fallbackStream) return Promise.resolve(false);
        console.warn('[Emby Multi Window] Native video fallback:', reason);
        return switchSlotStream(
            slot,
            fallbackStream,
            '原始视频无法正常解码，正在切换兼容播放…',
            true
        );
    }

    function scheduleNativeDecodeCheck(slot) {
        if (!slot.cacheStream || !slot.stream.nativeTrial || slot.fallbackStarted) {
            return;
        }
        clearTimeout(slot.videoDecodeTimer);
        var startTime = slot.video.currentTime || 0;
        var startFrames = 0;
        if (slot.video.getVideoPlaybackQuality) {
            startFrames = slot.video.getVideoPlaybackQuality().totalVideoFrames || 0;
        }
        var renderedFrame = false;
        if (typeof slot.video.requestVideoFrameCallback === 'function') {
            slot.video.requestVideoFrameCallback(function () {
                renderedFrame = true;
            });
        }
        slot.videoDecodeTimer = setTimeout(function () {
            var advanced = (slot.video.currentTime || 0) - startTime > 1;
            var currentFrames = slot.video.getVideoPlaybackQuality ?
                slot.video.getVideoPlaybackQuality().totalVideoFrames || 0 : 0;
            var hasVideoFrame = renderedFrame || currentFrames > startFrames ||
                (!slot.video.requestVideoFrameCallback && !slot.video.getVideoPlaybackQuality);
            if (!document.hidden && !slot.video.paused && advanced && (slot.video.videoWidth === 0 || !hasVideoFrame)) {
                switchToFallback(slot, 'audio advanced without decoded video frames')
                    .catch(function () {});
            }
        }, 3500);
    }

    function removeSlot(id, keepalive) {
        var slot = slots.get(id);
        if (!slot) {
            return;
        }
        if (dragState && (dragState.tile === slot.tile || dragState.target === slot.tile)) {
            clearDragState();
        }
        // Removing a tile can end a gesture without a pointerup or focusout.
        if (keyboardControl && slot.tile.contains(keyboardControl)) {
            keyboardControl = null;
            scheduleControlsIdle();
        }
        sliderPointers.forEach(function (drag, pointerId) {
            if (drag.slot === slot) finishSliderDrag(pointerId);
        });
        reportStopped(slot, keepalive);
        slots.delete(id);
        destroyMedia(slot);
        slot.tile.remove();
        updateGrid();
        notifyPlayerChange();
    }

    function populateSegments(slot) {
        var select = slot.segmentSelect;
        select.innerHTML = '';
        var full = document.createElement('option');
        full.value = '';
        full.textContent = slot.segments.length ? '完整视频（不循环）' : '没有已保存片段';
        select.appendChild(full);
        slot.segments.forEach(function (segment) {
            var option = document.createElement('option');
            option.value = segment.id;
            option.textContent = segment.name + '  ' + formatTime(segment.startMs / 1000) +
                '–' + formatTime(segment.endMs / 1000);
            option.dataset.originalText = option.textContent;
            select.appendChild(option);
        });
        select.disabled = !slot.segments.length;
    }

    function loadSegments(slot) {
        return fetch(slot.endpoints.segments, {signal: slot.metadataController.signal}).then(function (response) {
            if (!response.ok) {
                throw new Error('HTTP ' + response.status);
            }
            return response.json();
        }).catch(function () {
            return slot.localSegments || [];
        }).then(function (segments) {
            if (slot.metadataController.signal.aborted) return;
            slot.segments = (Array.isArray(segments) ? segments : [])
                .map(normalizeSegment)
                .filter(function (segment) {
                    return segment.endMs > segment.startMs;
                })
                .sort(function (a, b) {
                    return a.order - b.order || a.startMs - b.startMs;
                });
            populateSegments(slot);
        });
    }

    function formatBytes(bytes) {
        bytes = Math.max(0, Number(bytes) || 0);
        if (bytes < 1024 * 1024) {
            return (bytes / 1024).toFixed(bytes < 10240 ? 1 : 0) + ' KB';
        }
        return (bytes / 1024 / 1024).toFixed(bytes < 100 * 1024 * 1024 ? 1 : 0) +
            ' MB';
    }

    function setSegmentCacheLabel(slot, prefix, title) {
        if (!slot.segmentSelect) {
            return;
        }
        Array.from(slot.segmentSelect.options).forEach(function (option) {
            if (option.dataset.originalText) {
                option.textContent = option.dataset.originalText;
            }
        });
        var selected = slot.segmentSelect.selectedOptions[0];
        if (prefix && selected && selected.dataset.originalText) {
            selected.textContent = prefix + ' · ' + selected.dataset.originalText;
        }
        slot.segmentSelect.title = title || '';
    }

    function cancelClipCache(slot, resumeHls) {
        slot.clipCacheGeneration = (slot.clipCacheGeneration || 0) + 1;
        if (slot.clipCacheController) {
            slot.clipCacheController.abort();
            slot.clipCacheController = null;
        }
        var abandonedStream = slot.clipCacheStream;
        slot.clipCacheStream = null;
        if (abandonedStream && !streamMatches(slot.stream, abandonedStream)) {
            stopActiveEncoding(slot, abandonedStream, web && slot.stopped).catch(function () {});
        }
        slot.clipCacheLoading = false;
        slot.clipCacheReady = false;
        slot.clipCacheProtectedKeys = null;
        if (resumeHls && slot.hls && !slot.stopped) {
            try {
                slot.hls.startLoad(slot.video.currentTime || -1);
            } catch (error) {}
        }
    }

    function currentLevelDetails(slot) {
        if (!slot.hls) {
            return null;
        }
        if (slot.hls.latestLevelDetails) {
            return slot.hls.latestLevelDetails;
        }
        var levelIndex = slot.hls.currentLevel;
        if (levelIndex < 0) {
            levelIndex = slot.hls.loadLevel;
        }
        var level = slot.hls.levels && slot.hls.levels[levelIndex];
        return level && level.details || null;
    }

    function mediaDurationSeconds(slot) {
        var runtimeTicks = Number(slot && slot.item && slot.item.RunTimeTicks) ||
            Number(slot && slot.mediaSource && slot.mediaSource.RunTimeTicks);
        if (runtimeTicks > 0) {
            return runtimeTicks / 10000000;
        }
        if (slot && slot.originalClip) return slot.originalClip.duration;
        var videoDuration = Number(slot && slot.video && slot.video.duration);
        return Number.isFinite(videoDuration) && videoDuration > 0 ?
            videoDuration : 0;
    }

    function clipCacheWindow(slot, segment, details, aligned) {
        var fragments = details && details.fragments || [];
        var longestFragment = fragments.reduce(function (longest, fragment) {
            return Math.max(longest, Number(fragment.duration) || 0);
        }, 0);
        // A forced keyframe-aligned transcode with a frozen local VOD needs
        // only a few complete fragments on either side. Unknown encoders and
        // stream-copy playlists keep the larger long-GOP margin.
        var guard = Math.min(
            CLIP_CACHE_MAX_GUARD_SECONDS,
            Math.max(aligned ? 12 : CLIP_CACHE_GUARD_SECONDS, Math.round(longestFragment * 4))
        );
        var start = Math.max(0, segment.startMs / 1000 - guard);
        var end = segment.endMs / 1000 + guard;
        var duration = mediaDurationSeconds(slot);
        if (duration > 0) {
            end = Math.min(duration, end);
        }
        return {
            start: start,
            end: Math.max(start, end),
            guardSeconds: guard
        };
    }

    function clipFragmentPlan(
        slot,
        segment,
        suppliedDetails,
        suppliedWindow
    ) {
        var details = suppliedDetails || currentLevelDetails(slot);
        var windowRange = suppliedWindow ||
            clipCacheWindow(slot, segment, details);
        return (details && details.fragments || []).map(function (fragment) {
            var metadata = fragmentMetadata(fragment, fragment.url);
            var rangeStart = Number(fragment.byteRangeStartOffset);
            var rangeEnd = Number(fragment.byteRangeEndOffset);
            rangeStart = Number.isFinite(rangeStart) ? rangeStart : 0;
            rangeEnd = Number.isFinite(rangeEnd) ? rangeEnd : 0;
            return Object.assign(metadata, {
                fragment: fragment,
                rangeStart: rangeStart,
                rangeEnd: rangeEnd,
                key: mediaCacheKey({
                    url: fragment.url,
                    rangeStart: rangeStart,
                    rangeEnd: rangeEnd
                })
            });
        }).filter(function (entry) {
            // HLS.js may request preceding keyframe/decode data and can buffer
            // slightly beyond the loop boundary. Cache a bounded guard area so
            // those requests still hit memory after the encoding is stopped.
            return entry.end > windowRange.start &&
                entry.start < windowRange.end;
        }).sort(function (first, second) {
            return first.start - second.start;
        });
    }

    function clipPlaybackFragment(plan, segment) {
        var startSeconds = Math.max(0, Number(segment && segment.startMs) || 0) /
            1000;
        return (plan || []).find(function (entry) {
            return entry.start <= startSeconds && entry.end > startSeconds;
        }) || (plan || []).find(function (entry) {
            return entry.end > startSeconds;
        }) || null;
    }

    function planCoversWindow(plan, windowRange) {
        if (!plan.length) {
            return false;
        }
        if (plan[0].start > windowRange.start + 0.5 ||
            plan[plan.length - 1].end < windowRange.end - 0.5) {
            return false;
        }
        return !plan.some(function (entry, index) {
            return index > 0 && entry.start > plan[index - 1].end + 0.5;
        });
    }

    function createPlaybackSessionId() {
        if (crypto.randomUUID) {
            return crypto.randomUUID().replace(/-/g, '');
        }
        return Date.now().toString(36) +
            Math.random().toString(36).slice(2) +
            Math.random().toString(36).slice(2);
    }

    function createClipCacheStream(slot, windowRange) {
        var template = slot.cacheStreamTemplate || slot.cacheStream;
        if (!template || !isHlsStream(template)) {
            return null;
        }
        var playSessionId = createPlaybackSessionId();
        var url = new URL(template.url, location.href);
        // A clip changes only the transcode session and starting position.
        // Leave all negotiated tracks, resolution and bitrate parameters intact.
        Array.from(url.searchParams.keys()).forEach(function (key) {
            if (/^(playsessionid|starttimeticks)$/i.test(key)) url.searchParams.delete(key);
        });
        url.searchParams.set('PlaySessionId', playSessionId);
        url.searchParams.set(
            'StartTimeTicks',
            String(Math.max(0, Math.round(windowRange.start * 10000000)))
        );
        return Object.assign({}, template, {
            url: url.href,
            playSessionId: playSessionId,
            isHls: true,
            cacheWindowStart: windowRange.start
        });
    }

    function restoreOnlinePlayback(slot, reason, positionMs) {
        var resumeMs = Number.isFinite(positionMs) ? positionMs :
            Math.max(0, sourceTime(slot) * 1000);
        var target = !slot.directPlaybackFailed && slot.directStream ||
            createClipCacheStream(slot, {start: resumeMs / 1000});
        if (!target) {
            return Promise.reject(new Error('没有可恢复的在线播放流。'));
        }
        slot.forceClipCache = false;
        cancelClipCache(slot, false);
        releaseMediaCache(slot);
        labelNetworkPlayback(slot);
        if (slot.preparingClipAt == null && Number.isFinite(positionMs) && streamMatches(slot.stream, target)) {
            seekExact(slot.video, positionMs);
        }
        return switchSlotStream(slot, target, reason, false, resumeMs);
    }

    function playlistVariantUrl(text, baseUrl, cacheStream) {
        var lines = String(text || '').split(/\r?\n/);
        var best = null;
        var attributes = null;
        var mse = window.ManagedMediaSource || window.MediaSource;
        for (var index = 0; index < lines.length; index += 1) {
            var line = lines[index].trim();
            if (/^#EXT-X-STREAM-INF:/i.test(line)) {
                attributes = line.slice(line.indexOf(':') + 1).trim();
                continue;
            }
            if (attributes === null || !line || line.charAt(0) === '#') continue;
            // The first rendition may be a low-bandwidth preview. Compare the
            // variants offered by this negotiated master, never the tile size.
            var resolution = /(?:^|,)\s*RESOLUTION=(\d+)x(\d+)/i.exec(attributes);
            var bandwidth = /(?:^|,)\s*BANDWIDTH=(\d+)/i.exec(attributes);
            var codecs = /(?:^|,)\s*CODECS="([^"]+)"/i.exec(attributes);
            attributes = null;
            if (codecs) {
                var videoCodec = codecs[1].split(',').map(function (value) { return value.trim(); })
                    .find(function (value) { return /^(avc[13]|hev1|hvc1|av01|vp0?9)/i.test(value); });
                if (!videoCodec && !resolution && /^(mp4a|ac-3|ec-3|opus)/i.test(codecs[1])) continue;
                if (videoCodec && mse && mse.isTypeSupported &&
                    !mse.isTypeSupported('video/mp4; codecs="' + videoCodec + '"')) continue;
            }
            var pixels = resolution ? Number(resolution[1]) * Number(resolution[2]) : 0;
            var rate = bandwidth ? Number(bandwidth[1]) : 0;
            if (!best || pixels > best.pixels || (pixels === best.pixels && rate > best.rate)) {
                best = {uri: line, pixels: pixels, rate: rate};
            }
        }
        return best ? authenticatedFragmentUrl(null, new URL(best.uri, baseUrl).href, cacheStream) : '';
    }

    function parseMediaPlaylist(text, playlistUrl) {
        var lines = String(text || '').split(/\r?\n/);
        var fragments = [];
        var mediaSequence = 0;
        var timeline = 0;
        var pendingDuration = null;
        var pendingRange = null;
        var nextRangeStart = 0;
        var targetDuration = 0;
        var keyTag = '';
        var keyResource = null;
        var initSegment = null;
        var discontinuity = 0;
        var version = 3;
        if (/#EXT-X-(?:DEFINE|SKIP|PART|GAP|I-FRAMES-ONLY)(?=:|\s|$)/im.test(text)) {
            throw new Error('当前 HLS 清单包含暂不支持离线缓存的标签');
        }
        lines.forEach(function (rawLine) {
            var line = rawLine.trim();
            var match;
            if (!line) {
                return;
            }
            match = /^#EXT-X-VERSION:(\d+)/i.exec(line);
            if (match) { version = Number(match[1]); return; }
            match = /^#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)/i.exec(line);
            if (match) { discontinuity = Number(match[1]); return; }
            if (line === '#EXT-X-DISCONTINUITY') { discontinuity += 1; return; }
            if (/^#EXT-X-KEY:/i.test(line)) {
                var method = /(?:^|,)METHOD=([^,]+)/i.exec(line.slice(line.indexOf(':') + 1));
                if (!method || !/^(NONE|AES-128)$/i.test(method[1])) {
                    throw new Error('当前 HLS 加密方式不支持片段离线缓存');
                }
                keyTag = rewritePlaylistUris(line, playlistUrl);
                var keyUri = /URI="([^"]+)"/i.exec(keyTag);
                keyResource = method[1].toUpperCase() === 'NONE' ? null :
                    Object.assign(playlistResource(keyUri && keyUri[1], 0, 0), {resourceType: 'key'});
                return;
            }
            if (/^#EXT-X-MAP:/i.test(line)) {
                var mapTag = rewritePlaylistUris(line, playlistUrl);
                var mapUri = /URI="([^"]+)"/i.exec(mapTag);
                var mapRange = /BYTERANGE="(\d+)@(\d+)"/i.exec(mapTag);
                if (/BYTERANGE=/i.test(mapTag) && !mapRange) {
                    throw new Error('初始化段字节范围缺少显式偏移');
                }
                initSegment = Object.assign(playlistResource(mapUri && mapUri[1],
                    mapRange ? Number(mapRange[2]) : 0,
                    mapRange ? Number(mapRange[2]) + Number(mapRange[1]) : 0),
                    {tag: mapTag, keyTag: keyTag, keyResource: keyResource});
                return;
            }
            match = /^#EXT-X-MEDIA-SEQUENCE:(\d+)/i.exec(line);
            if (match) {
                mediaSequence = Number(match[1]) || 0;
                return;
            }
            match = /^#EXT-X-TARGETDURATION:([\d.]+)/i.exec(line);
            if (match) {
                targetDuration = Number(match[1]) || 0;
                return;
            }
            match = /^#EXTINF:([\d.]+)/i.exec(line);
            if (match) {
                pendingDuration = Number(match[1]) || 0;
                return;
            }
            match = /^#EXT-X-BYTERANGE:(\d+)(?:@(\d+))?/i.exec(line);
            if (match) {
                var length = Number(match[1]) || 0;
                var offset = match[2] == null ?
                    nextRangeStart : Number(match[2]) || 0;
                pendingRange = {
                    start: offset,
                    end: offset + length
                };
                nextRangeStart = offset + length;
                return;
            }
            if (line.charAt(0) === '#' || pendingDuration == null) {
                return;
            }
            var duration = Math.max(0, pendingDuration);
            fragments.push({
                sn: mediaSequence + fragments.length,
                cc: discontinuity,
                keyTag: keyTag,
                keyResource: keyResource,
                initSegment: initSegment,
                start: timeline,
                duration: duration,
                url: new URL(line, playlistUrl).href,
                byteRangeStartOffset: pendingRange ?
                    pendingRange.start : 0,
                byteRangeEndOffset: pendingRange ?
                    pendingRange.end : 0
            });
            timeline += duration;
            pendingDuration = null;
            pendingRange = null;
        });
        if (!fragments.length) {
            throw new Error('HLS 媒体清单中没有分片');
        }
        return {
            fragments: fragments,
            targetduration: targetDuration,
            version: version
        };
    }

    function rewritePlaylistUris(line, baseUrl) {
        return line.replace(/URI="([^"]+)"/g, function (_, uri) {
            return 'URI="' + new URL(uri, baseUrl).href + '"';
        });
    }

    function playlistResource(url, rangeStart, rangeEnd) {
        if (!url) { throw new Error('HLS 依赖资源缺少 URI'); }
        return {url: url, rangeStart: rangeStart, rangeEnd: rangeEnd,
            key: mediaCacheKey({url: url, rangeStart: rangeStart, rangeEnd: rangeEnd})};
    }

    function clipPlanDependencies(plan) {
        var resources = new Map();
        plan.forEach(function (entry) {
            var fragment = entry.fragment;
            [fragment.keyResource, fragment.initSegment,
                fragment.initSegment && fragment.initSegment.keyResource].forEach(function (resource) {
                if (resource) { resources.set(resource.key, resource); }
            });
        });
        return Array.from(resources.values());
    }

    function createOfflinePlaylist(plan, details, url) {
        if (!plan.length) { throw new Error('本地清单没有分片'); }
        var first = plan[0].fragment;
        var target = Math.ceil(Math.max.apply(null, plan.map(function (entry) {
            return entry.duration;
        })));
        var lines = ['#EXTM3U', '#EXT-X-VERSION:' + Math.max(7, details.version || 3),
            '#EXT-X-TARGETDURATION:' + target, '#EXT-X-PLAYLIST-TYPE:VOD',
            '#EXT-X-MEDIA-SEQUENCE:' + (Number(first.sn) || 0),
            '#EXT-X-DISCONTINUITY-SEQUENCE:' + (Number(first.cc) || 0)];
        var lastCc = first.cc;
        var lastKey = '';
        var lastMap = '';
        plan.forEach(function (entry) {
            var fragment = entry.fragment;
            if (fragment.cc !== lastCc) { lines.push('#EXT-X-DISCONTINUITY'); lastCc = fragment.cc; }
            var map = fragment.initSegment;
            if (map && map.tag !== lastMap) {
                if (map.keyTag && map.keyTag !== lastKey) {
                    lines.push(map.keyTag); lastKey = map.keyTag;
                }
                lines.push(map.tag); lastMap = map.tag;
            }
            if (fragment.keyTag && fragment.keyTag !== lastKey) {
                lines.push(fragment.keyTag); lastKey = fragment.keyTag;
            }
            lines.push('#EXTINF:' + entry.duration.toFixed(6) + ',');
            if (entry.rangeEnd > entry.rangeStart) {
                lines.push('#EXT-X-BYTERANGE:' + (entry.rangeEnd - entry.rangeStart) + '@' + entry.rangeStart);
            }
            lines.push(entry.url);
        });
        lines.push('#EXT-X-ENDLIST');
        return {url: url, text: lines.join('\n') + '\n', start: plan[0].start,
            end: plan[plan.length - 1].end};
    }

    async function fetchPlaylistText(url, cacheStream, signal) {
        var response = await fetch(
            authenticatedFragmentUrl(null, url, cacheStream),
            {
                method: 'GET',
                cache: 'no-store',
                mode: web ? 'same-origin' : 'cors',
                credentials: 'omit',
                signal: signal
            }
        );
        if (!response.ok) {
            throw new Error('HLS 清单 HTTP ' + response.status);
        }
        return {text: await response.text(), url: response.url || url};
    }

    async function loadClipPlaylistDetails(slot, cacheStream, signal) {
        var master = await fetchPlaylistText(
            cacheStream.url,
            cacheStream,
            signal
        );
        var masterText = master.text;
        if (/#EXT-X-MEDIA:.*TYPE=AUDIO.*URI=/i.test(masterText) ||
            /#EXT-X-MEDIA:.*URI=.*TYPE=AUDIO/i.test(masterText)) {
            throw new Error('当前 HLS 使用独立音轨，保留在线播放');
        }
        var mediaUrl = master.url;
        var mediaText = masterText;
        if (!/#EXTINF:/i.test(masterText)) {
            mediaUrl = playlistVariantUrl(
                masterText,
                master.url,
                cacheStream
            );
            if (!mediaUrl) {
                throw new Error('HLS 主清单中没有媒体清单地址');
            }
            var media = await fetchPlaylistText(
                mediaUrl,
                cacheStream,
                signal
            );
            mediaText = media.text;
            mediaUrl = media.url;
        }
        var details = parseMediaPlaylist(mediaText, mediaUrl);
        diagnosticLog('clip-cache-playlist-loaded', {
            masterUrl: diagnosticSafeUrl(cacheStream.url),
            mediaUrl: diagnosticSafeUrl(mediaUrl),
            fragmentCount: details.fragments.length,
            targetDuration: details.targetduration,
            state: diagnosticSlotState(slot)
        });
        return details;
    }

    async function waitForClipFragmentPlan(
        slot,
        segment,
        cacheStream,
        windowRange,
        signal
    ) {
        if (typeof slot.clipCachePlanProvider === 'function') {
            return Promise.resolve(
                slot.clipCachePlanProvider(cacheStream, windowRange, signal)
            ).then(function (details) {
                var testPlan = clipFragmentPlan(
                    slot,
                    segment,
                    details,
                    windowRange
                );
                if (!planCoversWindow(testPlan, windowRange)) {
                    throw new Error('测试清单没有覆盖片段保护区');
                }
                return {
                    plan: testPlan,
                    details: details,
                    windowRange: windowRange
                };
            });
        }
        var details = await loadClipPlaylistDetails(
            slot,
            cacheStream,
            signal
        );
        var plan = clipFragmentPlan(
            slot,
            segment,
            details,
            windowRange
        );
        if (!planCoversWindow(plan, windowRange)) {
            throw new Error('HLS 清单没有覆盖片段保护区');
        }
        return {
            plan: plan,
            details: details,
            windowRange: windowRange
        };
    }

    function authenticatedFragmentUrl(slot, fragmentUrl, cacheStream) {
        cacheStream = cacheStream || slot.clipCacheStream || slot.cacheStream;
        var parsed = new URL(fragmentUrl, cacheStream.url);
        var source = new URL(cacheStream.url);
        if (web && (parsed.origin !== location.origin || source.origin !== location.origin)) {
            throw new Error('片段资源不在当前 Emby 服务器上，已保留在线播放。');
        }
        ['api_key', 'DeviceId', 'MediaSourceId', 'PlaySessionId'].forEach(function (name) {
            if (!parsed.searchParams.has(name) && source.searchParams.has(name)) {
                parsed.searchParams.set(name, source.searchParams.get(name));
            }
        });
        return parsed.href;
    }

    function waitForRetry(milliseconds, signal) {
        return new Promise(function (resolve, reject) {
            var timer = setTimeout(function () {
                if (signal) signal.removeEventListener('abort', abort);
                resolve();
            }, milliseconds);
            function abort() {
                clearTimeout(timer);
                reject(new DOMException('已取消缓存', 'AbortError'));
            }
            if (signal && signal.aborted) abort();
            else if (signal) signal.addEventListener('abort', abort, {once: true});
        });
    }

    async function readClipResource(response, entry, remaining) {
        var expected = entry.rangeEnd - entry.rangeStart;
        var length = Number(response.headers.get('Content-Length'));
        function rejectBody(message) {
            if (response.body) response.body.cancel().catch(function () {});
            throw new Error(message);
        }
        if (expected > 0) {
            // A server ignoring Range could send the entire movie for
            // every fragment. Reject before allocating its ArrayBuffer.
            var range = response.headers.get('Content-Range');
            var match = range && /^bytes (\d+)-(\d+)\/(?:\d+|\*)$/i.exec(range);
            if (response.status !== 206 || (range && (!match ||
                Number(match[1]) !== entry.rangeStart || Number(match[2]) + 1 !== entry.rangeEnd))) {
                rejectBody('服务器没有返回指定的分片范围');
            }
        }
        if (length > remaining || expected > remaining) rejectBody('片段超过当前内存上限');
        var data = await response.arrayBuffer();
        if (expected > 0 && data.byteLength !== expected) throw new Error('分片字节范围响应不完整');
        if (entry.resourceType === 'key' && data.byteLength !== 16) throw new Error('AES-128 密钥长度不正确');
        return data;
    }

    async function fetchClipFragment(
        slot,
        entry,
        protectedKeys,
        signal,
        cacheStream
    ) {
        if (!slot.mediaCacheInflight) {
            slot.mediaCacheInflight = new Map();
        }
        var existing = slot.mediaCache.get(entry.key);
        if (existing) {
            return existing.size || 0;
        }
        var inflight = slot.mediaCacheInflight &&
            slot.mediaCacheInflight.get(entry.key);
        if (inflight) {
            await inflight;
            existing = slot.mediaCache.get(entry.key);
            if (existing) {
                return existing.size || 0;
            }
        }
        var headers = {};
        if (entry.rangeEnd > entry.rangeStart) {
            headers.Range = 'bytes=' + entry.rangeStart + '-' + (entry.rangeEnd - 1);
        }
        diagnosticLog('clip-fragment-fetch-start', {
            url: diagnosticSafeUrl(entry.url),
            start: entry.start,
            end: entry.end,
            rangeStart: entry.rangeStart,
            rangeEnd: entry.rangeEnd,
            state: diagnosticSlotState(slot)
        });
        var requestStartedAt = performance.now();
        var request = (async function () {
            var response;
            var attempt = 0;
            for (attempt = 0; attempt < 7; attempt += 1) {
                response = await fetch(
                    authenticatedFragmentUrl(slot, entry.url, cacheStream),
                    {
                        method: 'GET',
                        headers: headers,
                        cache: 'no-store',
                        mode: web ? 'same-origin' : 'cors',
                        credentials: 'omit',
                        signal: signal
                    }
                );
                if (response.ok) {
                    break;
                }
                if (response.body) response.body.cancel().catch(function () {});
                diagnosticLog('clip-fragment-fetch-retry', {
                    url: diagnosticSafeUrl(entry.url),
                    status: response.status,
                    attempt: attempt + 1,
                    state: diagnosticSlotState(slot)
                }, 'warn');
                if (![404, 409, 425, 500, 503].includes(response.status) ||
                    attempt === 6) {
                    throw new Error('分片 HTTP ' + response.status);
                }
                await waitForRetry(Math.min(2000, 250 * Math.pow(2, attempt)), signal);
            }
            var data = await readClipResource(response, entry, slot.mediaCacheLimitBytes - slot.mediaCacheBytes);
            if (signal && signal.aborted) throw new DOMException('已取消缓存', 'AbortError');
            slot.cacheNetworkLoads = (slot.cacheNetworkLoads || 0) + 1;
            if (!putMediaCache(slot, entry.key, data, {
                url: entry.url,
                start: entry.start,
                duration: entry.duration,
                end: entry.end,
                clipPrefetched: true
            }, protectedKeys)) {
                throw new Error('片段超过当前 ' +
                    Math.round(slot.mediaCacheLimitBytes / 1024 / 1024) +
                    ' MB 内存上限');
            }
            diagnosticLog('clip-fragment-fetch-complete', {
                url: diagnosticSafeUrl(entry.url),
                start: entry.start,
                end: entry.end,
                bytes: data.byteLength,
                attempts: attempt + 1,
                durationMs: Math.round(performance.now() - requestStartedAt),
                state: diagnosticSlotState(slot)
            });
            return data.byteLength;
        }());
        slot.mediaCacheInflight.set(entry.key, request);
        try {
            return await request;
        } finally {
            if (slot.mediaCacheInflight.get(entry.key) === request) {
                slot.mediaCacheInflight.delete(entry.key);
            }
        }
    }

    async function prefetchClipFragments(
        slot,
        plan,
        protectedKeys,
        controller,
        generation,
        cacheStream
    ) {
        var completed = 0;
        var cachedBytes = 0;
        var mediaSeconds = 0;
        var totalSeconds = plan.reduce(function (sum, entry) {
            return sum + (entry.duration || 0);
        }, 0);
        var startedAt = performance.now();
        for (var index = 0; index < plan.length; index += 1) {
            if (slot.clipCacheGeneration !== generation) {
                return {
                    bytes: cachedBytes,
                    durationMs: performance.now() - startedAt
                };
            }
            var bytes = await fetchClipFragment(
                slot,
                plan[index],
                protectedKeys,
                controller.signal,
                cacheStream
            );
            if (slot.clipCacheGeneration !== generation) break;
            cachedBytes += bytes;
            mediaSeconds += plan[index].duration || 0;
            completed += 1;
            var elapsedSeconds = Math.max(
                0.001,
                (performance.now() - startedAt) / 1000
            );
            var speedText = formatBytes(cachedBytes / elapsedSeconds) + '/s';
            if (mediaSeconds > 0) {
                var rate = mediaSeconds / elapsedSeconds;
                speedText += ' · 缓存 ' + rate.toFixed(1) + '×';
                if (completed > 1 && mediaSeconds < totalSeconds) {
                    speedText += ' · 剩约 ' + Math.ceil((totalSeconds - mediaSeconds) / rate) + ' 秒';
                }
            }
            slot.status.textContent = '缓存分片 ' + completed + '/' +
                plan.length + ' · ' + formatBytes(cachedBytes) +
                ' · ' + speedText;
            setSegmentCacheLabel(
                slot,
                '缓存 ' + completed + '/' + plan.length,
                '已缓存 ' + formatBytes(cachedBytes) +
                    '，平均 ' + speedText
            );
        }
        return {
            bytes: cachedBytes,
            mediaSeconds: mediaSeconds,
            durationMs: performance.now() - startedAt
        };
    }

    function waitForClipPlaybackReady(slot, segment, signal) {
        var video = slot.video;
        if (signal.aborted) return Promise.reject(new DOMException('已取消缓存', 'AbortError'));
        var startSeconds = segment.startMs / 1000;
        if (!video.addEventListener || !video.removeEventListener) {
            seekExact(video, segment.startMs);
            return Promise.resolve(video.play()).then(function () {});
        }
        return new Promise(function (resolve, reject) {
            var settled = false;
            var decodedFrame = false;
            var playRequested = false;
            var events = [
                'loadedmetadata',
                'canplay',
                'playing',
                'progress',
                'seeked',
                'timeupdate'
            ];
            var timer = setTimeout(function () {
                finish(new Error(
                    '片段起点已缓存，但 ' +
                    Math.round(CLIP_READY_TIMEOUT_MS / 1000) +
                    ' 秒内没有开始播放'
                ));
            }, CLIP_READY_TIMEOUT_MS);

            function cleanup() {
                clearTimeout(timer);
                signal.removeEventListener('abort', abort);
                events.forEach(function (eventName) {
                    video.removeEventListener(eventName, check);
                });
            }

            function abort() {
                finish(new DOMException('已取消缓存', 'AbortError'));
            }

            function finish(error) {
                if (settled) {
                    return;
                }
                settled = true;
                cleanup();
                if (error) {
                    reject(error);
                } else {
                    resolve();
                }
            }

            function requestPlayback() {
                if (playRequested || settled) {
                    return;
                }
                if (slot.userPaused) {
                    finish();
                    return;
                }
                playRequested = true;
                diagnosticLog('clip-play-request-after-buffer', {
                    state: diagnosticSlotState(slot)
                });
                var playPromise;
                try {
                    playPromise = video.play();
                } catch (error) {
                    finish(error);
                    return;
                }
                if (typeof video.requestVideoFrameCallback === 'function') {
                    video.requestVideoFrameCallback(function () {
                        if (settled) {
                            return;
                        }
                        diagnosticLog('clip-first-frame-after-buffer', {
                            state: diagnosticSlotState(slot)
                        });
                        finish();
                    });
                }
                Promise.resolve(playPromise).then(function () {
                    diagnosticLog('clip-play-started-after-buffer', {
                        state: diagnosticSlotState(slot)
                    });
                    finish();
                }).catch(function (error) {
                    if (settled) return;
                    if (error.name === 'NotAllowedError' || (error.name === 'AbortError' && video.paused)) {
                        slot.status.hidden = false;
                        slot.status.textContent = '片段已缓冲，点击画面开始播放';
                        finish();
                        return;
                    }
                    finish(error);
                });
            }

            function check(event) {
                if (playRequested && event && event.type === 'playing') {
                    diagnosticLog('clip-playing-after-buffer', {
                        state: diagnosticSlotState(slot)
                    });
                    finish();
                    return;
                }
                var range = bufferedRangeAt(video, startSeconds);
                var hasDecodedDimensions = video.videoWidth > 0 &&
                    video.videoHeight > 0;
                var hasCurrentData = video.readyState >=
                    HTMLMediaElement.HAVE_CURRENT_DATA;
                if (range && range.ahead >= 0.35 && !video.seeking &&
                    (decodedFrame || hasDecodedDimensions || hasCurrentData)) {
                    requestPlayback();
                }
            }

            signal.addEventListener('abort', abort, {once: true});
            events.forEach(function (eventName) {
                video.addEventListener(eventName, check);
            });
            if (typeof video.requestVideoFrameCallback === 'function') {
                video.requestVideoFrameCallback(function () {
                    decodedFrame = true;
                    check();
                });
            }
            seekExact(video, segment.startMs);
            check();
        });
    }

    function restartSegmentLoop(slot, boundaryMs) {
        if (!slot.activeSegment || slot.loopSeeking || slot.userPaused || slot.switchingStream || slot.stopped) {
            return;
        }
        if (slot.clipCacheLoading || slot.preparingClipAt != null) return;
        // The rendered frame may lead video.currentTime. Use the same clock
        // that triggered the boundary so an uncached clip never seeks back.
        if (settings.mediaCacheMode !== 'off' && !localClip(slot) &&
            (slot.video.ended || boundaryMs >= slot.activeSegment.endMs)) {
            slot.userPaused = true;
            slot.loopHeld = true;
            slot.video.pause();
            setSegmentCacheLabel(slot, '未缓存', '已暂停重复读取，请提高缓存上限或选择在线循环');
            setPlaybackStatus(slot, 'cache-failed', '片段未能缓存，已暂停循环。可提高缓存上限或手动开启在线循环。');
            return;
        }
        diagnosticLog('loop-seek-start', {
            targetSeconds: slot.activeSegment.startMs / 1000,
            state: diagnosticSlotState(slot)
        });
        slot.loopSeeking = true;
        clearTimeout(slot.loopSeekTimer);
        seekSource(slot, slot.activeSegment.startMs);
        // A seek itself makes HLS.js choose the required fragment. Repeatedly
        // stopping and restarting its controllers here races SourceBuffer
        // updates and can leave audio and video on different append cycles.
        slot.video.play().catch(function () {});
        slot.loopSeekTimer = setTimeout(function () {
            diagnosticLog('loop-seek-timeout', {
                state: diagnosticSlotState(slot)
            }, 'warn');
            slot.loopSeeking = false;
            slot.loopSeekTimer = null;
        }, LOOP_SEEK_TIMEOUT_MS);
    }

    function cancelSegmentBoundaryMonitor(slot) {
        if (slot && slot.segmentFrameCallbackId != null &&
            slot.video &&
            typeof slot.video.cancelVideoFrameCallback === 'function') {
            try {
                slot.video.cancelVideoFrameCallback(slot.segmentFrameCallbackId);
            } catch (error) {}
        }
        if (slot) {
            slot.segmentFrameCallbackId = null;
        }
    }

    function startSegmentBoundaryMonitor(slot) {
        var video = slot && slot.video;
        if (!video ||
            typeof video.requestVideoFrameCallback !== 'function' ||
            slot.segmentFrameCallbackId != null) {
            return;
        }
        function checkFrame(now, metadata) {
            slot.segmentFrameCallbackId = null;
            slot.lastSegmentFrameAt = performance.now();
            if (slot.stopped) {
                return;
            }
            if (slot.activeSegment && !slot.loopSeeking && !video.seeking) {
                var mediaTime = Number(metadata && metadata.mediaTime);
                var currentMs = sourceTime(slot, mediaTime) * 1000;
                if (currentMs < slot.activeSegment.startMs - 500 ||
                    currentMs >= slot.activeSegment.endMs) {
                    restartSegmentLoop(slot, currentMs);
                }
            }
            slot.segmentFrameCallbackId =
                video.requestVideoFrameCallback(checkFrame);
        }
        slot.segmentFrameCallbackId =
            video.requestVideoFrameCallback(checkFrame);
    }

    function finishSegmentLoopSeek(slot) {
        clearTimeout(slot.loopSeekTimer);
        slot.loopSeekTimer = null;
        slot.loopSeeking = false;
        diagnosticLog('loop-seek-complete', {
            state: diagnosticSlotState(slot)
        });
    }

    function stopActiveEncoding(slot, stream, keepalive) {
        if (!stream || stream.playMethod !== 'Transcode' || !stream.playSessionId) {
            return Promise.resolve();
        }
        if (encodingStops.has(stream)) return encodingStops.get(stream);
        var url = new URL(slot.endpoints.stopEncoding, location.href);
        url.searchParams.set('PlaySessionId', stream.playSessionId);
        var controller = new AbortController();
        var timer = setTimeout(function () { controller.abort(); }, 8000);
        var stop = fetch(url.href, {
            method: 'POST',
            signal: controller.signal,
            keepalive: !!keepalive
        }).then(function (response) {
            if (!response.ok) {
                throw new Error('停止转码 HTTP ' + response.status);
            }
        }).catch(function (error) {
            encodingStops.delete(stream);
            throw error;
        }).finally(function () { clearTimeout(timer); });
        encodingStops.set(stream, stop);
        return stop;
    }

    function canReuseClip(slot, segment) {
        if (slot.originalClip) {
            return slot.clipCacheReady && !slot.clipCacheLoading && !slot.switchingStream &&
                !slot.video.error && slot.stream.url === slot.originalClip.url &&
                segment.startMs >= slot.originalClip.start * 1000 - 0.001 &&
                segment.endMs <= slot.originalClip.end * 1000 + 0.001;
        }
        var offline = slot.clipOfflinePlaylist;
        if (!offline || slot.clipCacheLoading || !slot.clipCacheReady || !slot.mediaCacheEnabled ||
            slot.switchingStream || slot.recoveringCache || !slot.clipCacheProtectedKeys ||
            slot.video.error || slot.playbackPhase === 'hls-fatal' || slot.playbackPhase === 'media-error' ||
            !slot.clipCacheWindow) return false;
        // Keep a complete keyframe/decode margin around the new seek. At
        // either end of the source no extra fragments exist to fetch.
        var margin = slot.clipCacheWindow.guardSeconds / 2;
        if (!(segment.startMs >= 0 && segment.endMs > segment.startMs) ||
            segment.endMs / 1000 > offline.end + 0.001) return false;
        var from = Math.max(0, segment.startMs / 1000 - margin);
        var to = Math.min(mediaDurationSeconds(slot) || Infinity, segment.endMs / 1000 + margin);
        if (from < offline.start - 0.001 || to > offline.end + 0.001) return false;
        return slot.clipCacheProtectedKeys.size > 0 &&
            Array.from(slot.clipCacheProtectedKeys).every(function (key) { return slot.mediaCache.has(key); });
    }

    function waitForOriginalFrame(video, signal) {
        return new Promise(function (resolve, reject) {
            var events = ['loadeddata', 'canplay', 'seeked', 'error'];
            var timer = setTimeout(function () { finish(new Error('原片解码超时')); }, CLIP_READY_TIMEOUT_MS);
            function finish(error) {
                clearTimeout(timer);
                events.forEach(function (name) { video.removeEventListener(name, check); });
                signal.removeEventListener('abort', check);
                if (error) reject(error);
                else resolve();
            }
            function check() {
                if (signal.aborted) return finish(new DOMException('取消缓存', 'AbortError'));
                if (video.error) return finish(new Error('无法解码原片'));
                if (!video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
                    video.videoWidth && video.videoHeight) finish();
            }
            events.forEach(function (name) { video.addEventListener(name, check); });
            signal.addEventListener('abort', check);
            check();
        });
    }

    // A false result asks the caller to use its existing HLS path. Aborted
    // operations belong to an old selection and must never start a session.
    async function cacheOriginal(slot, segment) {
        var startedAt = performance.now();
        var generation = ++slot.clipCacheGeneration;
        var controller = new AbortController();
        slot.clipCacheController = controller;
        slot.clipCacheLoading = true;
        var timer = setTimeout(function () { controller.abort(); }, 30000);
        function current() {
            return !slot.stopped && slot.activeSegment === segment && slot.clipCacheGeneration === generation;
        }
        setSegmentCacheLabel(slot, '读取原片', '按需读取原文件，不进行转码');
        setPlaybackStatus(slot, 'clip-cache', '正在读取原片索引…');
        try {
            var clip = await EmbyOriginalClip.create({
                url: slot.directStream.url,
                start: segment.startMs / 1000, end: segment.endMs / 1000,
                limit: slot.mediaCacheLimitBytes, signal: controller.signal,
                progress: function (loaded, length) {
                    if (!current()) return;
                    clearTimeout(timer);
                    timer = setTimeout(function () { controller.abort(); }, 30000);
                    var elapsed = Math.max(0.001, (performance.now() - startedAt) / 1000);
                    slot.status.textContent = '正在缓存原片 · ' + Math.floor(loaded * 100 / length) +
                        '% · ' + formatBytes(loaded / elapsed) + '/s';
                }
            });
            clearTimeout(timer);
            if (!current()) return true;
            if (clip.blob.size > slot.mediaCacheLimitBytes) throw new RangeError('原片超过单画面缓存上限');
            var resume = sourceTime(slot);
            if (resume < clip.start || resume >= clip.end - 0.15) resume = clip.start;
            var url = URL.createObjectURL(clip.blob);
            slot.originalClip = {url: url, offset: clip.offset, duration: clip.duration, start: clip.start, end: clip.end};
            slot.clipCacheBytes = clip.blob.size;
            var stream = Object.assign({}, slot.directStream, {url: url, nativeTrial: false});
            await switchSlotStream(slot, stream, '正在打开原片缓存…', false, (resume - clip.offset) * 1000, true);
            if (!current()) return true;
            await waitForOriginalFrame(slot.video, controller.signal);
            if (!current()) return true;
            slot.clipCacheReady = true;
            var seconds = Math.max(0.001, (performance.now() - startedAt) / 1000);
            var summary = formatBytes(slot.clipCacheBytes) + ' · 平均 ' + formatBytes(slot.clipCacheBytes / seconds) + '/s';
            setSegmentCacheLabel(slot, '✓ 原片内存', '原片已缓存，无需转码 · ' + summary);
            showTransientPlaybackStatus(slot, 'memory-ready', '原片缓存已就绪 · ' + summary);
            return true;
        } catch (error) {
            if (!current()) return true;
            diagnosticLog('original-clip-unavailable', {reason: error.message}, 'warn');
            if (slot.originalClip) {
                // Do not reopen the original before trying an HLS copy.
                slot.originalClipFailed = true;
                slot.preparingClipAt = segment.startMs;
                detachStream(slot, true);
                releaseMediaCache(slot);
                return false;
            }
            if (error instanceof RangeError && /超过单画面/.test(error.message)) {
                await restoreOnlinePlayback(slot, '片段超过缓存上限，正在恢复播放…', segment.startMs);
                setSegmentCacheLabel(slot, '在线单次', '原片超过单画面缓存上限');
                showTransientPlaybackStatus(slot, 'online', '片段超过缓存上限，本次播放结束后暂停');
                return true;
            }
            return false;
        } finally {
            clearTimeout(timer);
            if (current()) {
                slot.clipCacheLoading = false;
                slot.clipCacheController = null;
            }
        }
    }

    async function cacheActiveSegment(slot) {
        var segment = slot.activeSegment;
        if (!segment || slot.stopped) {
            return;
        }
        if (canReuseClip(slot, segment)) {
            cancelLoopSeek(slot);
            seekSource(slot, segment.startMs);
            slot.video.play().catch(function () {});
            setSegmentCacheLabel(slot, slot.originalClip ? '✓ 原片内存' : '✓ 内存', '已复用当前画面的内存片段');
            showTransientPlaybackStatus(slot, 'memory-ready', '已复用内存片段，无需重新转码');
            return;
        }
        diagnosticLog('clip-cache-start', {
            segment: {
                id: segment.id,
                name: segment.name,
                startMs: segment.startMs,
                endMs: segment.endMs
            },
            state: diagnosticSlotState(slot)
        });
        var cacheTemplate = slot.cacheStreamTemplate || slot.cacheStream;
        var levelDetails = currentLevelDetails(slot);
        cancelClipCache(slot, false);
        releaseMediaCache(slot);
        slot.forceClipCache = false;
        // Stop the old consumer before either cache path starts. A parallel
        // online seek would read the same section again and may start a
        // second transcode. Retain the target for progress and cancellation.
        slot.preparingClipAt = segment.startMs;
        detachStream(slot, true);
        stopActiveEncoding(slot, slot.stream).catch(function () {});
        if (canCacheOriginal(slot)) {
            if (await cacheOriginal(slot, segment)) return;
            if (slot.stopped || slot.activeSegment !== segment || settings.mediaCacheMode === 'off') return;
        }
        if (!isHlsStream(cacheTemplate) || !canCacheHls()) {
            await restoreOnlinePlayback(slot, '无法缓存，正在恢复在线播放…', segment.startMs);
            if (slot.stopped || slot.activeSegment !== segment || settings.mediaCacheMode === 'off') return;
            setSegmentCacheLabel(slot, '在线单次', '当前媒体不支持片段缓存');
            showTransientPlaybackStatus(slot, 'online', '无法缓存片段，本次播放结束后暂停');
            return;
        }
        cacheTemplate.isHls = true;
        // A fresh session starts before the guard window and only moves forward.
        var aligned = /[?&]AllowVideoStreamCopy=false(?:&|$)/i.test(cacheTemplate.url) &&
            /[?&]VideoCodec=h264(?:&|$)/i.test(cacheTemplate.url);
        var sessionWindow = clipCacheWindow(slot, segment, levelDetails, aligned);
        var cacheStream = createClipCacheStream(slot, sessionWindow);
        if (!cacheStream) {
            await restoreOnlinePlayback(slot, '无法创建缓存会话，正在恢复在线播放…', segment.startMs);
            return;
        }
        slot.clipCacheStream = cacheStream;
        slot.mediaCacheEnabled = false;
        slot.clipCacheLoading = true;
        slot.clipCacheReady = false;
        var generation = (slot.clipCacheGeneration || 0) + 1;
        slot.clipCacheGeneration = generation;
        var controller = new AbortController();
        slot.clipCacheController = controller;
        setPlaybackStatus(
            slot,
            'clip-cache',
            '正在建立片段缓存会话…'
        );
        setSegmentCacheLabel(
            slot,
            '缓存中',
            '正在顺序缓存 HLS 分片，就绪后从内存播放'
        );
        var cacheStage = '建立独立 HLS 缓存会话';
        try {
            diagnosticLog('clip-cache-session-created', {
                url: diagnosticSafeUrl(cacheStream.url),
                sessionStart: sessionWindow.start,
                sessionEnd: sessionWindow.end,
                state: diagnosticSlotState(slot)
            });
            var planResult = await waitForClipFragmentPlan(
                slot,
                segment,
                cacheStream,
                sessionWindow,
                controller.signal
            );
            if (slot.clipCacheGeneration !== generation || slot.activeSegment !== segment) return;
            // The first manifest reveals the actual GOP cadence. For long
            // fragments, request a matching earlier session before any media
            // fetch, rather than seeking backwards inside a running transcode.
            var required = clipCacheWindow(slot, segment, planResult.details, aligned);
            if (required.start < sessionWindow.start) {
                await stopActiveEncoding(slot, cacheStream).catch(function () {});
                if (slot.clipCacheGeneration !== generation || slot.activeSegment !== segment) return;
                cacheStream = createClipCacheStream(slot, required);
                slot.clipCacheStream = cacheStream;
                planResult = await waitForClipFragmentPlan(slot, segment, cacheStream, required, controller.signal);
                if (slot.clipCacheGeneration !== generation || slot.activeSegment !== segment) return;
            } else if (required.guardSeconds !== sessionWindow.guardSeconds) {
                // The current manifest also covers the end of the video.
                // A changed trailing guard doesn't require a new session.
                planResult.plan = clipFragmentPlan(slot, segment, planResult.details, required);
                if (!planCoversWindow(planResult.plan, required)) throw new Error('HLS 清单没有覆盖片段保护区');
                planResult.windowRange = required;
            }
            var plan = planResult.plan;
            var dependencies = clipPlanDependencies(plan);
            var resources = dependencies.concat(plan);
            var cachedWindow = planResult.windowRange;
            slot.clipCacheWindow = cachedWindow;
            diagnosticLog('clip-cache-plan', {
                fragmentCount: plan.length,
                windowStart: cachedWindow.start,
                windowEnd: cachedWindow.end,
                guardSeconds: cachedWindow.guardSeconds,
                state: diagnosticSlotState(slot)
            });
            if (slot.clipCacheGeneration !== generation || slot.activeSegment !== segment) {
                return;
            }
            var protectedKeys = new Set(resources.map(function (entry) {
                return entry.key;
            }));
            slot.clipCacheProtectedKeys = protectedKeys;
            var playbackFragment = clipPlaybackFragment(plan, segment);
            if (!playbackFragment) {
                throw new Error('HLS 清单中没有覆盖片段起点的分片');
            }
            slot.status.textContent = '正在从保护区起点顺序缓存';
            cacheStage = '下载 HLS 分片';
            var prefetchResult = await prefetchClipFragments(
                slot,
                resources,
                protectedKeys,
                controller,
                generation,
                cacheStream
            );
            if (slot.clipCacheGeneration !== generation || slot.activeSegment !== segment) return;
            diagnosticLog('clip-cache-prefetch-complete', {
                bytes: prefetchResult.bytes,
                durationMs: Math.round(prefetchResult.durationMs),
                fragments: plan.length,
                state: diagnosticSlotState(slot)
            });
            slot.clipCacheBytes = resources.reduce(function (total, entry) {
                var cached = slot.mediaCache.get(entry.key);
                return total + (cached ? cached.size || 0 : 0);
            }, 0);
            var cacheComplete = resources.every(function (entry) {
                return slot.mediaCache.has(entry.key);
            });
            if (!cacheComplete) {
                throw new Error('片段缓存不完整');
            }
            slot.clipCacheReady = false;
            if (slot.clipCacheGeneration !== generation ||
                slot.activeSegment !== segment) {
                return;
            }
            cacheStage = '切换到内存片段';
            slot.status.textContent = '缓存完整 · 正在切换到内存播放…';
            slot.cacheStream = cacheStream;
            slot.clipOfflinePlaylist = createOfflinePlaylist(plan, planResult.details, cacheStream.url);
            slot.forceClipCache = true;
            slot.mediaCacheEnabled = true;
            if (typeof slot.clipCacheActivationProvider === 'function') {
                slot.preparingClipAt = null;
                await slot.clipCacheActivationProvider(cacheStream, segment);
            } else {
                await switchSlotStream(
                    slot,
                    cacheStream,
                    '缓存完整 · 正在切换到内存播放…',
                    false,
                    segment.startMs,
                    true
                );
                await waitForClipPlaybackReady(slot, segment, controller.signal);
            }
            if (slot.clipCacheGeneration !== generation ||
                slot.activeSegment !== segment) {
                return;
            }
            slot.clipCacheReady = true;
            // A slow cleanup response must not prevent immediate local reuse.
            slot.clipCacheLoading = false;
            slot.clipCacheController = null;
            slot.clipCacheStream = null;
            setSegmentCacheLabel(slot, '✓ 内存', '当前片段已完整缓存到内存');
            showTransientPlaybackStatus(slot, 'memory-ready', '内存片段已就绪');
            cacheStage = '停止服务器转码';
            var stopEncodingWarning = '';
            try {
                await stopActiveEncoding(slot, cacheStream);
            } catch (stopError) {
                // The media bytes are already complete in memory. A failure of
                // the cleanup endpoint must not discard a valid clip cache.
                stopEncodingWarning = stopError.message || String(stopError);
                console.warn(
                    '[Emby Multi Window] 片段已缓存，但停止转码请求失败：',
                    stopError
                );
            }
            if (slot.clipCacheGeneration !== generation || slot.activeSegment !== segment) {
                return;
            }
            cacheStage = '启动内存循环';
            diagnosticLog('clip-cache-ready', {
                bytes: slot.clipCacheBytes,
                stopEncodingWarning: stopEncodingWarning,
                state: diagnosticSlotState(slot)
            });
            if (slot.userPaused) {
                showTransientPlaybackStatus(slot, 'memory-ready', '内存片段已就绪 · 已暂停');
            } else if (web && slot.video.paused) {
                setPlaybackStatus(slot, 'tap-to-play', '片段已缓冲，轻触画面播放');
            } else {
                showTransientPlaybackStatus(slot, 'memory-ready', '内存片段已就绪 · ' +
                    formatBytes(slot.clipCacheBytes) +
                    ' · 保护 ' + Math.round(cachedWindow.guardSeconds) + ' 秒' +
                    (stopEncodingWarning ? ' · 转码停止请求失败' : ''), 1800);
            }
            setSegmentCacheLabel(
                slot,
                '✓ 内存',
                '当前片段已完整缓存到内存：' + formatBytes(slot.clipCacheBytes) +
                    '；片段前后保护区目标 ' +
                    Math.round(cachedWindow.guardSeconds) + ' 秒' +
                    (stopEncodingWarning ?
                        '；服务器转码停止请求失败：' + stopEncodingWarning : '')
            );
            showToast('片段已缓存到内存：' + formatBytes(slot.clipCacheBytes) +
                ' · 保护 ' + Math.round(cachedWindow.guardSeconds) + ' 秒' +
                ' · 缓存用时 ' + (prefetchResult.durationMs / 1000).toFixed(1) + ' 秒' +
                ' · ' + (prefetchResult.mediaSeconds * 1000 / Math.max(1, prefetchResult.durationMs)).toFixed(1) + '×' +
                (stopEncodingWarning ? '；但转码停止请求失败' : ''));
        } catch (error) {
            if (controller.signal.aborted ||
                slot.clipCacheGeneration !== generation) {
                return;
            }
            slot.clipCacheLoading = false;
            slot.clipCacheReady = false;
            slot.clipCacheController = null;
            slot.clipCacheProtectedKeys = null;
            if (cacheStream) {
                stopActiveEncoding(slot, cacheStream).catch(function () {});
            }
            slot.clipCacheStream = null;
            if ((slot.preparingClipAt != null || streamMatches(slot.stream, cacheStream)) && !slot.stopped) {
                await restoreOnlinePlayback(slot, '内存缓存失败 · 正在恢复在线播放…',
                    segment.startMs).catch(function () {});
                if (slot.activeSegment !== segment || slot.stopped || settings.mediaCacheMode === 'off') return;
            } else {
                releaseMediaCache(slot);
            }
            diagnosticLog('clip-cache-failed', {
                stage: cacheStage,
                error: diagnosticError(error),
                state: diagnosticSlotState(slot)
            }, 'error');
            setSegmentCacheLabel(
                slot,
                '在线单次',
                cacheStage + '失败：' + (error.message || error)
            );
            if (web && !slot.video.paused) {
                showTransientPlaybackStatus(slot, 'cache-failed', '未能缓存，本次播放结束后暂停');
            } else {
                setPlaybackStatus(
                    slot,
                    'cache-failed',
                    '片段缓存失败（' + cacheStage + '）：' +
                        (error.message || error)
                );
            }
            showToast('片段缓存失败（' + cacheStage + '）：' +
                (error.message || error), 10000);
        }
    }

    function loadThumbnails(slot) {
        slot.chapters = (Array.isArray(slot.item.Chapters) ? slot.item.Chapters : []).slice().sort(function (a, b) {
            return Number(a.StartPositionTicks) - Number(b.StartPositionTicks);
        });
        return fetch(slot.endpoints.thumbnailSet, {signal: slot.metadataController.signal}).then(function (response) {
            if (!response.ok) {
                throw new Error('HTTP ' + response.status);
            }
            return response.json();
        }).then(function (result) {
            slot.thumbnails = (result && Array.isArray(result.Thumbnails) ?
                result.Thumbnails : []).slice().sort(function (a, b) {
                return Number(a.PositionTicks) - Number(b.PositionTicks);
            });
        }).catch(function () {
            slot.thumbnails = [];
        });
    }

    function findEntry(entries, ticks, field) {
        var selected = null;
        (entries || []).some(function (entry) {
            if ((Number(entry[field]) || 0) <= ticks) {
                selected = entry;
                return false;
            }
            return !!selected;
        });
        return selected;
    }

    function updatePreview(slot, value) {
        var percent = Math.max(0, Math.min(1, Number(value) / 1000 || 0));
        var runtimeTicks = mediaDurationSeconds(slot) * 10000000;
        var ticks = Math.max(0, runtimeTicks * percent);
        var thumbnail = findEntry(slot.thumbnails, ticks, 'PositionTicks');
        var chapter = findEntry(slot.chapters, ticks, 'StartPositionTicks');
        var previewLabel = (chapter && chapter.Name ? chapter.Name + ' · ' : '') +
            formatTime(ticks / 10000000);
        var hasImage = !!(thumbnail && thumbnail.ImageTag);
        var requestedWidth = hasImage ? settings.previewWidth :
            Math.max(82, Math.min(220, previewLabel.length * 7 + 22));
        var width = Math.min(requestedWidth, Math.max(80, slot.tile.clientWidth - 20));
        slot.preview.style.width = width + 'px';
        slot.preview.style.left = 'clamp(' + Math.round(width / 2) + 'px,' +
            (percent * 100) + '%,calc(100% - ' + Math.round(width / 2) + 'px))';
        slot.previewText.textContent = previewLabel;
        slot.preview.classList.toggle('no-image', !hasImage);
        if (hasImage) {
            var imageUrl = new URL(slot.endpoints.thumbnailImage);
            imageUrl.searchParams.set('MaxWidth', String(settings.previewWidth));
            imageUrl.searchParams.set('Tag', thumbnail.ImageTag);
            imageUrl.searchParams.set('PositionTicks', thumbnail.PositionTicks);
            slot.previewImage.style.backgroundImage =
                'url("' + imageUrl.href.replace(/"/g, '%22') + '")';
            slot.previewImage.hidden = false;
        } else {
            slot.previewImage.style.backgroundImage = '';
            slot.previewImage.hidden = true;
        }
        slot.preview.hidden = false;
    }

    function resumeFinishedSlot(slot) {
        // Seeking after the end clears video.ended, so check membership instead.
        if (slot.stopped && slots.get(slot.id) === slot) {
            slot.stopped = false;
            slot.restartHls = isHlsStream(slot.stream);
            slot.startReported = false;
            startProgressTimer(slot);
            startSegmentBoundaryMonitor(slot);
        }
    }

    function requestUserPlayback(slot) {
        resumeFinishedSlot(slot);
        slot.userPaused = false;
        if (slot.preparingClipAt != null) return;
        if (slot.loopHeld && slot.activeSegment) {
            slot.loopHeld = false;
            seekSource(slot, slot.activeSegment.startMs);
        }
        if (!slot.stopped && !slot.switchingStream &&
            (slot.restartHls || slot.video.error || slot.playbackPhase === 'hls-fatal' || slot.playbackPhase === 'network-stalled')) {
            var resumeMs = slot.activeSegment ? slot.activeSegment.startMs :
                (slot.video.ended ? 0 : sourceTime(slot) * 1000);
            cancelLoopSeek(slot);
            if (isHlsStream(slot.stream) || slot.originalClip) {
                // Do not try to resume a failed or expired transcode.
                restoreOnlinePlayback(slot, '正在重新连接…', resumeMs).catch(function () {
                    setPlaybackStatus(slot, 'hls-fatal', '重新连接失败，轻触画面重试');
                });
                return;
            }
            setPlaybackStatus(slot, 'reconnecting', '正在重新连接…');
            // A native WebKit video may be back in HAVE_NOTHING after a stalled
            // seek. Restore its position only after the new metadata arrives.
            attachStream(slot, slot.stream, resumeMs / 1000);
            return;
        }
        if (!web || !slot.stopped) {
            slot.video.play().catch(function (error) {
                if (!web || slot.stopped || error.name === 'AbortError') { return; }
                setPlaybackStatus(slot, 'tap-to-play', error.name === 'NotAllowedError' ?
                    '轻触画面播放' : '暂时无法播放，轻触画面重试');
            });
        }
    }

    function addAudioControls(video, volume, slider) {
        if (touchPlayer) {
            // iOS can leave volume fixed at 1, while muted is still user-controllable.
            try {
                video.volume = 0.5;
                volume.hidden = video.volume !== 0.5;
                video.volume = 1;
            } catch (error) { volume.hidden = true; }
        }
        var mute = document.createElement('button');
        mute.type = 'button';
        mute.className = 'mute';
        var icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        icon.setAttribute('viewBox', '0 0 24 24');
        icon.setAttribute('width', '18');
        icon.setAttribute('height', '18');
        icon.setAttribute('fill', 'none');
        icon.setAttribute('stroke', 'currentColor');
        icon.setAttribute('stroke-width', '2');
        icon.setAttribute('stroke-linecap', 'round');
        icon.setAttribute('stroke-linejoin', 'round');
        icon.setAttribute('aria-hidden', 'true');
        var path = document.createElementNS(icon.namespaceURI, 'path');
        icon.appendChild(path);
        mute.appendChild(icon);
        volume.before(mute);
        function updateAudio() {
            mute.title = video.muted ? '打开声音' : '静音';
            mute.setAttribute('aria-label', mute.title);
            mute.setAttribute('aria-pressed', String(video.muted));
            path.setAttribute('d', 'M11 4 5 9H2V15H5L11 20Z ' +
                (video.muted ? 'M16 9l6 6M22 9l-6 6' : 'M15 8q4 4 0 8M18 5q7 7 0 14'));
            slider.value = String(!touchPlayer && video.muted ? 0 : video.volume);
        }
        mute.addEventListener('click', function () {
            if (video.muted && !volume.hidden && video.volume === 0) { video.volume = 1; }
            // Keep unmute synchronous with the gesture for Safari.
            video.muted = !video.muted;
            updateAudio();
        });
        video.addEventListener('volumechange', updateAudio);
        updateAudio();
    }

    function createTile(slot) {
        var tile = document.createElement('section');
        tile.className = 'tile';
        tile.setAttribute('data-emby-portrait-viewport', '');
        tile.setAttribute('aria-label', displayName(slot.item));
        var video = document.createElement('video');
        video.controls = false;
        // attachStream requests play after the initial seek. Native autoplay
        // could fire earlier, including during a paused switch to cached HLS.
        video.autoplay = false;
        video.defaultMuted = settings.defaultMuted;
        video.muted = settings.defaultMuted;
        video.playsInline = true;
        video.preload = 'auto';
        var title = document.createElement('div');
        title.className = 'title';
        title.textContent = displayName(slot.item);
        title.title = title.textContent;
        var dragHandle = document.createElement('button');
        dragHandle.type = 'button';
        dragHandle.className = 'drag-handle';
        dragHandle.title = '拖动调整画面顺序';
        dragHandle.setAttribute('aria-label', '拖动调整画面顺序');
        dragHandle.draggable = !touchPlayer;
        dragHandle.textContent = '⠿';
        var close = document.createElement('button');
        close.type = 'button';
        close.className = 'close';
        close.title = '关闭此视频';
        close.setAttribute('aria-label', '关闭此视频');
        close.textContent = '×';
        var status = document.createElement('div');
        status.className = 'status';
        status.textContent = '正在连接 Emby…';

        var segmentHost = document.createElement('div');
        segmentHost.className = 'segments';
        var segmentSelect = document.createElement('select');
        segmentSelect.setAttribute('aria-label', '选择循环片段');
        segmentHost.appendChild(segmentSelect);

        var seekHost = document.createElement('div');
        seekHost.className = 'seek';
        var seekSlider = document.createElement('input');
        seekSlider.type = 'range';
        seekSlider.min = '0';
        seekSlider.max = '1000';
        seekSlider.step = '1';
        seekSlider.value = '0';
        seekSlider.setAttribute('aria-label', '播放进度');
        var preview = document.createElement('div');
        preview.className = 'preview';
        preview.hidden = true;
        var previewImage = document.createElement('div');
        previewImage.className = 'preview-image';
        previewImage.hidden = true;
        var previewText = document.createElement('div');
        previewText.className = 'preview-text';
        preview.append(previewImage, previewText);
        seekHost.append(seekSlider, preview);

        var transport = document.createElement('div');
        transport.className = 'transport';
        var play = document.createElement('button');
        play.type = 'button';
        play.className = 'play';
        play.title = '播放';
        play.textContent = '▶';
        var volume = document.createElement('label');
        volume.className = 'volume';
        var volumeSlider = document.createElement('input');
        volumeSlider.type = 'range';
        volumeSlider.min = '0';
        volumeSlider.max = '1';
        volumeSlider.step = '0.01';
        volumeSlider.setAttribute('aria-label', '音量');
        volume.append(volumeSlider);
        var time = document.createElement('div');
        time.className = 'time';
        time.textContent = '0:00';
        transport.append(play, volume, time);
        addAudioControls(video, volume, volumeSlider);
        if (touchPlayer) {
            bindTouchSort(dragHandle, tile);
        }

        var controls = document.createElement('div');
        controls.className = 'controls';
        controls.append(segmentHost, seekHost, transport);
        tile.append(video, title, dragHandle, close, status, controls);
        Object.assign(slot, {
            tile: tile,
            video: video,
            status: status,
            segmentSelect: segmentSelect,
            seekSlider: seekSlider,
            preview: preview,
            previewImage: previewImage,
            previewText: previewText,
            playButton: play,
            volumeSlider: volumeSlider,
            seekDragging: false
        });

        close.addEventListener('click', function () {
            removeSlot(slot.id);
        });
        dragHandle.addEventListener('dragstart', function (event) {
            dragState = {
                tile: tile,
                target: null,
                after: false
            };
            tile.classList.add('dragging');
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', slot.id);
        });
        // Some Chrome builds omit `drop` when the target contains a video or
        // an overlay. Commit the last valid hover target on dragend as a
        // fallback, which is especially important for a two-tile grid.
        dragHandle.addEventListener('dragend', commitDragState);
        dragHandle.addEventListener('keydown', function (event) {
            if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                event.preventDefault();
                moveTileByKeyboard(tile, -1);
            } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                event.preventDefault();
                moveTileByKeyboard(tile, 1);
            }
        });
        tile.addEventListener('dragover', function (event) {
            if (!dragState || dragState.tile === tile) {
                return;
            }
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            markDropTarget(tile);
        });
        tile.addEventListener('drop', function (event) {
            if (!dragState || dragState.tile === tile) {
                return;
            }
            event.preventDefault();
            commitDragState();
        });
        status.addEventListener('click', function () {
            requestUserPlayback(slot);
        });
        play.addEventListener('click', function () {
            if (slot.preparingClipAt != null) {
                slot.userPaused = !slot.userPaused;
                play.textContent = slot.userPaused ? '▶' : '❚❚';
                play.title = slot.userPaused ? '播放' : '暂停';
            } else if (video.paused) {
                requestUserPlayback(slot);
            } else {
                slot.userPaused = true;
                video.pause();
            }
        });
        volumeSlider.addEventListener('input', function () {
            video.volume = Number(volumeSlider.value);
            video.muted = video.volume === 0;
        });
        segmentSelect.addEventListener('change', function () {
            setSegmentCacheLabel(slot, '', '');
            slot.loopHeld = false;
            slot.activeSegment = slot.segments.find(function (segment) {
                return segment.id === segmentSelect.value;
            }) || null;
            if (slot.activeSegment) {
                resumeFinishedSlot(slot);
                slot.userPaused = false;
                var enabled = settings.mediaCacheMode !== 'off' && (canCacheOriginal(slot) ||
                    (canCacheHls() && isHlsStream(slot.cacheStreamTemplate)));
                if (!enabled && !localClip(slot) && !slot.clipCacheLoading) {
                    // Reuse the active online session, including native Safari HLS.
                    if (!slot.restartHls) seekExact(video, slot.activeSegment.startMs);
                    requestUserPlayback(slot);
                    labelNetworkPlayback(slot);
                } else if (!enabled) {
                    restoreOnlinePlayback(slot, '正在恢复在线播放…', slot.activeSegment.startMs)
                        .then(function () { if (!slot.userPaused) video.play().catch(function () {}); })
                        .catch(function (error) { showToast(error.message, 4800); });
                } else {
                    cacheActiveSegment(slot).catch(function (error) { showToast(error.message, 4800); });
                }
            } else if (localClip(slot) || slot.clipCacheLoading) {
                restoreOnlinePlayback(slot, '正在恢复在线播放…')
                    .catch(function (error) { showToast(error.message, 4800); });
            }
            reportProgress(slot, 'seek');
        });
        function pointerValue(event) {
            var rect = seekSlider.getBoundingClientRect();
            return Math.max(0, Math.min(1000,
                (event.clientX - rect.left) / Math.max(1, rect.width) * 1000));
        }
        function startSliderDrag(event) {
            if (event.button !== 0) return;
            var seeking = event.currentTarget === seekSlider;
            if (seeking) slot.seekDragging = true;
            sliderPointers.set(event.pointerId, {slot: slot, seeking: seeking});
        }
        seekSlider.addEventListener('pointerdown', startSliderDrag);
        volumeSlider.addEventListener('pointerdown', startSliderDrag);
        seekSlider.addEventListener('pointerenter', function (event) {
            updatePreview(slot, pointerValue(event));
        });
        seekSlider.addEventListener('pointermove', function (event) {
            updatePreview(slot, slot.seekDragging ? seekSlider.value : pointerValue(event));
        });
        seekSlider.addEventListener('pointerleave', function () {
            if (!slot.seekDragging) {
                preview.hidden = true;
            }
        });
        seekSlider.addEventListener('input', function () {
            updatePreview(slot, seekSlider.value);
            if (Number.isFinite(video.duration) && video.duration > 0) {
                var seekDuration = localClip(slot) ? mediaDurationSeconds(slot) : video.duration;
                var seconds = seekDuration * Number(seekSlider.value) / 1000;
                if (localClip(slot) && slot.activeSegment) {
                    seconds = Math.max(slot.activeSegment.startMs / 1000,
                        Math.min(slot.activeSegment.endMs / 1000 - 0.05, seconds));
                }
                seekSource(slot, seconds * 1000);
            }
        });
        seekSlider.addEventListener('change', function () {
            preview.hidden = true;
            reportProgress(slot, 'seek');
        });
        video.addEventListener('loadedmetadata', function () {
            diagnosticLog('video-loadedmetadata', {
                state: diagnosticSlotState(slot)
            });
        });
        video.addEventListener('timeupdate', function () {
            // requestVideoFrameCallback enforces the boundary at rendered-frame
            // cadence. Use timeupdate when background rendering suppresses frames too.
            if ((typeof video.requestVideoFrameCallback !== 'function' ||
                performance.now() - (slot.lastSegmentFrameAt || 0) > 500) &&
                slot.activeSegment && !slot.loopSeeking && !video.seeking) {
                var currentMs = sourceTime(slot) * 1000;
                if (currentMs < slot.activeSegment.startMs - 500 ||
                    currentMs >= slot.activeSegment.endMs) {
                    restartSegmentLoop(slot, currentMs);
                }
            }
            var displayDuration = localClip(slot) ? mediaDurationSeconds(slot) : video.duration;
            time.textContent = formatTime(sourceTime(slot)) +
                (Number.isFinite(displayDuration) ? ' / ' + formatTime(displayDuration) : '');
            if (!slot.seekDragging && Number.isFinite(displayDuration) && displayDuration > 0) {
                seekSlider.value = String(Math.round(sourceTime(slot) / displayDuration * 1000));
            }
        });
        video.addEventListener('playing', function () {
            clearTimeout(slot.waitingTimer);
            if (!slot.clipCacheLoading) {
                status.hidden = true;
                slot.playbackPhase = '';
            }
            play.textContent = '❚❚';
            play.title = '暂停';
            reportStart(slot);
            scheduleNativeDecodeCheck(slot);
            diagnosticLog('video-playing', {
                state: diagnosticSlotState(slot)
            });
        });
        video.addEventListener('waiting', function () {
            diagnosticLog('video-waiting', {
                state: diagnosticSlotState(slot)
            }, 'warn');
            clearTimeout(slot.waitingTimer);
            slot.waitingTimer = setTimeout(function () {
                if (video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) {
                    return;
                }
                if (!slot.clipCacheReady) {
                    if (web && ['media-error', 'hls-fatal', 'tap-to-play'].includes(slot.playbackPhase)) { return; }
                    setPlaybackStatus(slot, 'network-buffering', '网络缓冲中…');
                    if (web) {
                        slot.waitingTimer = setTimeout(function () {
                            if (!slot.stopped && !slot.switchingStream && !slot.clipCacheLoading &&
                                slot.playbackPhase === 'network-buffering' &&
                                video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) {
                                setPlaybackStatus(slot, 'network-stalled', '缓冲时间较长，轻触画面重新连接');
                            }
                        }, 6000);
                    }
                    diagnosticLog('video-waiting-confirmed', {
                        source: 'network',
                        state: diagnosticSlotState(slot)
                    }, 'warn');
                    return;
                }
                if (slot.originalClip) {
                    setPlaybackStatus(slot, 'decode-waiting', '正在解码原片缓存…');
                    return;
                }
                var range = bufferedRangeAt(video, video.currentTime || 0);
                var recentCacheHit = slot.lastCacheHitAt &&
                    performance.now() - slot.lastCacheHitAt < 2000;
                setPlaybackStatus(
                    slot,
                    range ? 'decode-waiting' : 'mse-waiting',
                    range ?
                        '内存数据已写入，正在等待视频解码…' :
                        (recentCacheHit ?
                            '已从内存读取分片，正在写入播放缓冲…' :
                            '播放缓冲缺失，等待 HLS.js 从内存追加…')
                );
                diagnosticLog('video-waiting-confirmed', {
                    source: range ? 'decoder' :
                        (recentCacheHit ? 'mse-after-cache-hit' :
                            'mse-before-cache-hit'),
                    state: diagnosticSlotState(slot)
                }, 'warn');
            }, 350);
        });
        video.addEventListener('stalled', function () {
            diagnosticLog('video-stalled', {
                state: diagnosticSlotState(slot)
            }, 'warn');
        });
        video.addEventListener('pause', function () {
            if (slot.preparingClipAt != null) return;
            play.textContent = '▶';
            play.title = '播放';
            reportProgress(slot, 'pause');
            diagnosticLog('video-pause', {
                state: diagnosticSlotState(slot)
            });
        });
        video.addEventListener('play', function () {
            resumeFinishedSlot(slot);
            reportProgress(slot, 'unpause');
            diagnosticLog('video-play', {
                state: diagnosticSlotState(slot)
            });
        });
        video.addEventListener('seeking', function () {
            diagnosticLog('video-seeking', {
                state: diagnosticSlotState(slot)
            });
        });
        video.addEventListener('seeked', function () {
            finishSegmentLoopSeek(slot);
            reportProgress(slot, 'seek');
            diagnosticLog('video-seeked', {
                state: diagnosticSlotState(slot)
            });
        });
        video.addEventListener('volumechange', function () {
            reportProgress(slot, 'volumechange');
        });
        video.addEventListener('ended', function () {
            diagnosticLog('video-ended', {
                state: diagnosticSlotState(slot)
            });
            if (slot.activeSegment) {
                restartSegmentLoop(slot, slot.activeSegment.endMs);
            } else {
                // WebKit can report ended=true and paused=false, then silently
                // resume when the user drags the seek slider back.
                if (!video.paused) { video.pause(); }
                reportStopped(slot);
            }
        });
        video.addEventListener('error', function () {
            diagnosticLog('video-error', {
                mediaError: video.error ? {
                    code: video.error.code,
                    message: video.error.message || ''
                } : null,
                state: diagnosticSlotState(slot)
            }, 'error');
            if (slot.switchingStream) {
                return;
            }
            if (slot.originalClip) {
                if (!slot.clipCacheLoading && !slot.stopped) {
                    slot.originalClipFailed = true;
                    restoreOnlinePlayback(slot, '原片缓存解码失败，正在恢复在线播放…',
                        slot.activeSegment && slot.activeSegment.startMs)
                        .catch(function (error) { setPlaybackStatus(slot, 'media-error', error.message); });
                }
                return;
            }
            if (slot.rangePlayer) {
                slot.rangePlayer.fail();
                return;
            }
            if (slot.cacheStream && slot.stream.nativeTrial &&
                !slot.fallbackStarted) {
                switchToFallback(slot, 'native media error').catch(function () {});
                return;
            }
            var message = video.error ?
                '播放失败（媒体错误 ' + video.error.code + '）' : '视频播放失败';
            setPlaybackStatus(slot, 'media-error', message + (web ? '，轻触重试' : ''));
        });
        populateSegments(slot);
        startSegmentBoundaryMonitor(slot);
        return tile;
    }

    function attachStream(slot, stream, startPositionSeconds) {
        stream = stream || slot.stream;
        if (shouldUseHlsJs(slot, stream)) {
            if (!Hls || (typeof Hls.isSupported === 'function' && !Hls.isSupported())) {
                return Promise.reject(new Error('当前浏览器无法播放此 HLS 转码流。'));
            }
            var hlsConfig = createHlsConfig(slot, startPositionSeconds);
            if (touchPlayer && window.ManagedMediaSource) {
                // iPhone requires either an AirPlay fallback or disabled remote
                // playback before ManagedMediaSource can start streaming.
                slot.video.disableRemotePlayback = true;
                hlsConfig.preferManagedMediaSource = true;
            }
            var hls = new Hls(hlsConfig);
            slot.hls = hls;
            slot.hlsMemoryLoaderEnabled = slot.mediaCacheEnabled;
            diagnosticLog('hls-attach', {
                url: diagnosticSafeUrl(stream.url),
                memoryLoader: slot.hlsMemoryLoaderEnabled,
                forceClipCache: !!slot.forceClipCache,
                config: {
                    enableWorker: hlsConfig.enableWorker,
                    workerPath: diagnosticSafeUrl(hlsConfig.workerPath),
                    maxBufferLength: hlsConfig.maxBufferLength,
                    maxMaxBufferLength: hlsConfig.maxMaxBufferLength,
                    backBufferLength: hlsConfig.backBufferLength,
                    maxBufferSize: hlsConfig.maxBufferSize,
                    startPosition: hlsConfig.startPosition
                },
                state: diagnosticSlotState(slot)
            });
            return new Promise(function (resolve, reject) {
                var settled = false;
                slot.cancelHlsAttach = function () {
                    if (!settled) {
                        settled = true;
                        reject(new DOMException('已取消加载视频', 'AbortError'));
                    }
                };
                hls.on(Hls.Events.MANIFEST_PARSED, function (event, data) {
                    diagnosticLog('hls-manifest-parsed', {
                        levels: data && data.levels ? data.levels.length : 0,
                        audioTracks: data && data.audioTracks ?
                            data.audioTracks.length : 0,
                        state: diagnosticSlotState(slot)
                    });
                    if (settled) {
                        return;
                    }
                    settled = true;
                    slot.cancelHlsAttach = null;
                    // Manifest attachment is complete. Do not make callers wait
                    // for play() to resolve; that promise can remain pending
                    // until HLS has buffered the selected time position.
                    resolve();
                    if (slot.forceClipCache || slot.userPaused) {
                        diagnosticLog('hls-play-deferred-for-clip-cache', {
                            startPosition: hlsConfig.startPosition,
                            state: diagnosticSlotState(slot)
                        });
                        return;
                    }
                    var playPromise;
                    try {
                        playPromise = slot.video.play();
                    } catch (error) {
                        diagnosticLog('hls-play-request-failed', {
                            error: diagnosticError(error),
                            state: diagnosticSlotState(slot)
                        }, 'warn');
                        return;
                    }
                    Promise.resolve(playPromise).catch(function (error) {
                        if (slot.stopped || slot.hls !== hls) { return; }
                        if (error.name === 'NotAllowedError') {
                            setPlaybackStatus(slot, 'tap-to-play', '点击画面开始播放');
                        } else {
                            diagnosticLog('hls-play-request-failed', {
                                error: diagnosticError(error),
                                state: diagnosticSlotState(slot)
                            }, 'warn');
                        }
                    });
                });
                if (Hls.Events.LEVEL_LOADED) {
                    hls.on(Hls.Events.LEVEL_LOADED, function (event, data) {
                        var details = data && data.details;
                        var fragments = details && details.fragments || [];
                        diagnosticLog('hls-level-loaded', {
                            level: data && data.level,
                            fragmentCount: fragments.length,
                            start: fragments.length ? fragments[0].start : null,
                            end: fragments.length ?
                                fragments[fragments.length - 1].start +
                                fragments[fragments.length - 1].duration : null,
                            targetDuration: details && details.targetduration,
                            state: diagnosticSlotState(slot)
                        });
                    });
                }
                [
                    ['FRAG_LOADING', 'hls-frag-loading'],
                    ['FRAG_LOADED', 'hls-frag-loaded'],
                    ['FRAG_BUFFERED', 'hls-frag-buffered'],
                    ['BUFFER_APPENDING', 'hls-buffer-appending'],
                    ['BUFFER_APPENDED', 'hls-buffer-appended']
                ].forEach(function (entry) {
                    var eventName = Hls.Events[entry[0]];
                    if (eventName) {
                        hls.on(eventName, function (event, data) {
                            diagnosticHlsEvent(slot, entry[1], data);
                        });
                    }
                });
                hls.on(Hls.Events.ERROR, function (event, data) {
                    var details = String(data && data.details || '');
                    var type = String(data && data.type || '');
                    var expectedClipAbort = details === 'aborted' &&
                        slot.clipCacheLoading && !(data && data.fatal);
                    if (expectedClipAbort) {
                        diagnosticHlsEvent(
                            slot,
                            'hls-load-aborted-for-clip-cache',
                            data,
                            'info'
                        );
                        return;
                    }
                    slot.lastHlsError = {
                        at: Date.now(),
                        details: details,
                        type: type,
                        fatal: !!(data && data.fatal)
                    };
                    diagnosticHlsEvent(
                        slot,
                        'hls-error',
                        data,
                        data && data.fatal ? 'error' : 'warn'
                    );
                    if (slot.clipCacheReady && !(data && data.fatal) &&
                        /buffer.*(?:stall|full)|stall.*buffer/i.test(details)) {
                        console.warn(
                            '[Emby Multi Window] cached clip HLS buffer warning:',
                            slot.lastHlsError
                        );
                    }
                    if (data && data.fatal) {
                        var error = new Error('HLS 播放失败：' +
                            (data.details || data.type || '未知错误'));
                        if (!settled) {
                            settled = true;
                            reject(error);
                        } else {
                            setPlaybackStatus(slot, 'hls-fatal', error.message + (web ? '，轻触重试' : ''));
                        }
                    }
                });
                hls.loadSource(stream.url);
                hls.attachMedia(slot.video);
            });
        }
        diagnosticLog('native-stream-attach', {
            url: diagnosticSafeUrl(stream.url),
            startPosition: Number.isFinite(Number(startPositionSeconds)) ?
                Number(startPositionSeconds) : 0,
            state: diagnosticSlotState(slot)
        });
        var startSeconds = Number.isFinite(Number(startPositionSeconds)) ?
            Math.max(0, Number(startPositionSeconds)) : 0;
        // On HTTP/1.1, Chromium can hold six long-lived native requests open
        // and starve every other tab, including the Emby API. Only extra
        // windows need bounded reads. HTTP/2 and the first window stay native.
        if (slot.rangePlayer) destroyLoaders(slot);
        var ranged;
        if (slot.extraWindow && !slot.rangeFailed && stream === slot.directStream &&
            typeof EmbyOriginalClip !== 'undefined' && EmbyOriginalClip.stream && window.MediaSource && /Chrom(e|ium)\//.test(navigator.userAgent) &&
            /^http\/1\./.test(performance.getEntriesByType('navigation')[0]?.nextHopProtocol || 'http/1.1') &&
            /^(mp4|mov|m4v)$/i.test(slot.mediaSource?.Container || '')) {
            ranged = slot.rangePlayer = EmbyOriginalClip.stream(slot.video, stream.url, startSeconds, function () {
                if (slot.stopped || slot.rangePlayer !== ranged) return;
                slot.rangeFailed = true;
                var resume = slot.video.readyState ? slot.video.currentTime : startSeconds;
                destroyLoaders(slot);
                attachStream(slot, stream, resume);
            });
        }
        slot.video.src = ranged ? ranged.url : stream.url;
        var started = false;

        function requestPlay() {
            if (slot.userPaused || slot.stopped || slot.stream && !streamMatches(slot.stream, stream)) {
                return;
            }
            var playPromise;
            try {
                playPromise = slot.video.play();
            } catch (error) {
                diagnosticLog('native-play-request-failed', {
                    error: diagnosticError(error),
                    state: diagnosticSlotState(slot)
                }, 'error');
                slot.status.hidden = false;
                slot.status.textContent = error.message || '视频播放失败';
                return;
            }
            Promise.resolve(playPromise).catch(function (error) {
                if (slot.stopped || slot.stream && !streamMatches(slot.stream, stream)) { return; }
                if (error.name === 'NotAllowedError') {
                    setPlaybackStatus(slot, 'tap-to-play', '点击画面开始播放');
                    return;
                }
                diagnosticLog('native-play-request-failed', {
                    error: diagnosticError(error),
                    state: diagnosticSlotState(slot)
                }, 'error');
            });
        }

        function startAfterMetadata() {
            if (ranged && slot.rangePlayer !== ranged) return;
            if (started || slot.stopped || slot.stream && !streamMatches(slot.stream, stream)) {
                return;
            }
            started = true;
            if (startSeconds > 0) {
                seekExact(slot.video, startSeconds * 1000);
                if (slot.video.seeking) {
                    slot.video.addEventListener('seeked', requestPlay, {
                        once: true
                    });
                    return;
                }
            }
            requestPlay();
        }

        // Starting playback before metadata and the initial seek lets the
        // audio clock run at the old position while video decoding is being
        // relocated. Mount first, seek once, and only then start both tracks.
        if (slot.video.readyState >= HTMLMediaElement.HAVE_METADATA) {
            startAfterMetadata();
        } else {
            slot.video.addEventListener(
                'loadedmetadata',
                startAfterMetadata,
                {once: true}
            );
        }
        return Promise.resolve();
    }

    function startProgressTimer(slot) {
        clearInterval(slot.progressTimer);
        slot.progressTimer = setInterval(function () {
            reportProgress(slot, 'timeupdate');
        }, PROGRESS_INTERVAL_MS);
    }

    function addPayload(payload) {
        if (!payload || !payload.item || !payload.stream || !payload.endpoints) {
            throw new Error('收到的播放数据不完整。');
        }
        if (slots.size >= MAX_SLOTS) {
            throw new Error('当前版本最多同时播放 ' + MAX_SLOTS + ' 个视频。');
        }
        if (slots.has(payload.requestId) || Array.from(slots.values()).some(function (slot) {
            // Different configured Emby servers can assign the same item ID.
            if (String(slot.item.Id) !== String(payload.item.Id)) return false;
            var first = new URL(slot.endpoints.reportStart, location.href);
            var second = new URL(payload.endpoints.reportStart, location.href);
            return first.origin === second.origin && first.pathname.toLowerCase() === second.pathname.toLowerCase();
        })) {
            throw new Error('这个视频已经在多画面窗口中。');
        }
        var directStream = payload.directStream ||
            (!payload.stream.isHls ? payload.stream : null);
        var cacheStream = payload.cacheStream ||
            (payload.stream.isHls ? payload.stream : payload.fallbackStream);
        // Opening a pane always starts from the original direct stream when
        // one is available. HLS is reserved for decode fallback and clip
        // prefetch, so opening a pane cannot block on cache/transcode startup.
        var selectedStream = directStream || cacheStream;
        var slot = Object.assign({}, payload, {
            id: payload.requestId,
            metadataController: new AbortController(),
            userPaused: false,
            restartHls: false,
            stream: selectedStream,
            directStream: directStream,
            cacheStream: cacheStream,
            cacheStreamTemplate: cacheStream,
            fallbackStream: streamMatches(selectedStream, directStream) ?
                cacheStream : null,
            startPositionMs: Math.max(0, Number(payload.startPositionTicks) || 0) / 10000,
            segments: [],
            thumbnails: [],
            chapters: [],
            activeSegment: null,
            startReported: false,
            stopped: false,
            hls: null,
            hlsMemoryLoaderEnabled: false,
            fallbackStarted: false,
            switchingStream: false,
            videoDecodeTimer: null,
            waitingTimer: null,
            mediaCache: new Map(),
            mediaCacheInflight: new Map(),
            mediaCacheBytes: 0,
            cacheHits: 0,
            cacheNetworkLoads: 0,
            clipCacheBytes: 0,
            clipCacheLoading: false,
            preparingClipAt: null,
            loopHeld: false,
            clipCacheReady: false,
            clipCacheGeneration: 0,
            clipCacheController: null,
            clipCacheStream: null,
            clipCacheProtectedKeys: null,
            clipCacheWindow: null,
            clipOfflinePlaylist: null,
            originalClip: null,
            originalClipFailed: false,
            recoveringCache: false,
            directPlaybackFailed: false,
            segmentFrameCallbackId: null,
            lastHlsError: null,
            loopSeeking: false,
            loopSeekTimer: null,
            forceClipCache: false,
            mediaCacheEnabled: false,
            mediaCacheLimitBytes: clampMediaCacheLimit(
                settings.mediaCacheLimitMb
            ) * 1024 * 1024,
            statusHideTimer: null,
            progressTimer: null,
            diagnosticTimer: null
        });
        diagnosticLog('slot-added', {
            stream: {
                url: diagnosticSafeUrl(selectedStream && selectedStream.url),
                isHls: isHlsStream(selectedStream),
                directAvailable: !!directStream,
                cacheAvailable: !!cacheStream
            },
            state: diagnosticSlotState(slot)
        });
        var tile = createTile(slot);
        slots.set(slot.id, slot);
        grid.appendChild(tile);
        updateGrid();
        notifyPlayerChange();
        var initialStartSeconds = slot.startPositionMs / 1000;
        slot.startPositionMs = 0;
        // Optional metadata can be much slower than playback, especially
        // while Emby generates previews. It must not block the next pane.
        loadThumbnails(slot);
        slot.segmentsReady = loadSegments(slot).catch(function () {});
        return attachStream(slot, slot.stream, initialStartSeconds)
            .then(function () {
                if (slot.stopped) { return; }
                startProgressTimer(slot);
                if (web) { return slot.id; }
                slot.diagnosticTimer = setInterval(function () {
                    if (slot.activeSegment && !slot.stopped) {
                        diagnosticLog('playback-snapshot', {
                            state: diagnosticSlotState(slot)
                        });
                    }
                }, 2000);
                showToast('已加入：' + displayName(slot.item));
            }).catch(function (error) {
                if (error.name === 'AbortError' && slot.stopped && !slots.has(slot.id)) return;
                diagnosticLog('slot-add-failed', {
                    error: diagnosticError(error),
                    state: diagnosticSlotState(slot)
                }, 'error');
                if (slots.get(slot.id) === slot) { removeSlot(slot.id); }
                throw error;
            });
    }

    async function drainPending(requestId) {
        if (draining) {
            drainAgain = true;
            return;
        }
        draining = true;
        try {
            if (settingsReadyPromise) {
                await settingsReadyPromise;
            }
            var currentWindowId = await playerWindowIdPromise;
            var all = await chrome.storage.session.get(null);
            var keys = Object.keys(all).filter(function (key) {
                var envelope = all[key];
                return key.indexOf(PENDING_PREFIX) === 0 &&
                    (!requestId || key === PENDING_PREFIX + requestId) &&
                    (!envelope.targetWindowId ||
                        envelope.targetWindowId === currentWindowId);
            });
            for (var i = 0; i < keys.length; i += 1) {
                var key = keys[i];
                var envelope = all[key];
                var payload = envelope.payload || envelope;
                var result = {type: 'EMBY_MULTIWINDOW_JOIN_RESULT', requestId: payload.requestId, ok: false};
                try {
                    await addPayload(payload);
                    result.ok = slots.has(payload.requestId) && !slots.get(payload.requestId).stopped;
                    if (!result.ok) result.error = '多画面已关闭。';
                } catch (error) {
                    result.error = error.message || '加入视频失败。';
                    showToast(result.error, 5200);
                } finally {
                    // addPayload cleans up any attached stream on failure.
                    // Rejected duplicates never started a transcode.
                    if (payload.confirmJoin) {
                        await chrome.runtime.sendMessage(result).catch(function () {});
                    }
                    await chrome.storage.session.remove(key);
                }
            }
        } finally {
            draining = false;
            if (drainAgain) {
                drainAgain = false;
                drainPending();
            }
        }
    }

    function hideControls() {
        clearTimeout(controlsTimer);
        stage.classList.add('controls-hidden');
        slots.forEach(function (slot) {
            slot.preview.hidden = true;
        });
    }

    function scheduleControlsIdle() {
        clearTimeout(controlsTimer);
        // A stationary pointer is not idle if the user is still scrubbing.
        if (!sliderPointers.size && !keyboardControl) {
            controlsTimer = setTimeout(hideControls, settings.controlsIdleMs);
        }
    }

    function revealControls(event) {
        // A layout or playback update can wake the per-video controls without
        // revealing the window toolbar in the middle of the picture.
        if (event && (event.pointerType || event.type === 'keydown')) {
            var pointing = event.pointerType === 'mouse' || event.pointerType === 'pen';
            stage.classList.toggle('toolbar-away', pointing && event.clientY > 56 &&
                !windowTools.contains(event.target));
        }
        stage.classList.remove('controls-hidden');
        scheduleControlsIdle();
    }

    function onQueueUpdated(message) {
        if (message && message.type === 'EMBY_MULTIWINDOW_QUEUE_UPDATED') {
            playerWindowIdPromise.then(function (windowId) {
                if (!message.targetWindowId || message.targetWindowId === windowId) {
                    drainPending(message.requestId);
                }
            });
        }
    }
    if (!web) { chrome.runtime.onMessage.addListener(onQueueUpdated); }
    chrome.storage.onChanged.addListener(function (changes, area) {
        if (area === 'sync' && changes.defaultMuted) {
            // A new default must never change sound on a running pane.
            var muted = changes.defaultMuted.newValue;
            settings.defaultMuted = typeof muted === 'boolean' ? muted : touchPlayer;
        }
        if (area === 'sync' && changes.previewWidth) {
            settings.previewWidth = Math.max(180,
                Math.min(520, Number(changes.previewWidth.newValue) || 280));
            document.documentElement.style.setProperty(
                '--preview-width',
                settings.previewWidth + 'px'
            );
        }
        if (area === 'sync' && changes.controlsIdleSeconds) {
            settings.controlsIdleMs = clampControlsIdleMs(
                changes.controlsIdleSeconds.newValue
            );
            revealControls();
        }
        if (area === 'sync' && (changes.mediaCacheMode || changes.mediaCacheLimitMb)) {
            var previousMode = settings.mediaCacheMode;
            var previousLimit = settings.mediaCacheLimitMb;
            if (changes.mediaCacheMode) {
                settings.mediaCacheMode = changes.mediaCacheMode.newValue === 'off' ? 'off' : 'memory';
            }
            if (changes.mediaCacheLimitMb) {
                settings.mediaCacheLimitMb = clampMediaCacheLimit(changes.mediaCacheLimitMb.newValue);
            }
            slots.forEach(function (slot) {
                slot.mediaCacheLimitBytes = settings.mediaCacheLimitMb * 1024 * 1024;
                if (!slot.activeSegment || slot.stopped) return;
                if (settings.mediaCacheMode === 'off') {
                    if (localClip(slot) || slot.clipCacheLoading) {
                        restoreOnlinePlayback(slot, '片段缓存已关闭 · 正在恢复在线播放…')
                            .catch(function (error) { showToast(error.message, 4800); });
                    } else {
                        setSegmentCacheLabel(slot, '在线', '正在在线循环');
                        if (slot.loopHeld) requestUserPlayback(slot);
                    }
                    return;
                }
                if ((slot.clipCacheBytes > slot.mediaCacheLimitBytes || !trimMediaCache(slot, slot.clipCacheProtectedKeys)) &&
                    (slot.clipCacheReady || slot.clipCacheLoading)) {
                    restoreOnlinePlayback(slot, '缓存超过新容量上限 · 正在恢复在线播放…')
                        .catch(function (error) { showToast(error.message, 4800); });
                } else if (!slot.clipCacheReady && !slot.clipCacheLoading &&
                    (previousMode === 'off' || settings.mediaCacheLimitMb > previousLimit)) {
                    if (slot.loopHeld) {
                        slot.loopHeld = false;
                        slot.userPaused = false;
                    }
                    cacheActiveSegment(slot).catch(function (error) { showToast(error.message, 4800); });
                }
            });
        }
        if (!web && area === 'session' && Object.keys(changes).some(function (key) {
            return key.indexOf(PENDING_PREFIX) === 0 && changes[key].newValue;
        })) {
            drainPending();
        }
    });
    ['pointermove', 'pointerdown', 'keydown'].forEach(function (name) {
        stage.addEventListener(name, function (event) {
            // Wait for a tap. Revealing controls under a second finger can
            // turn the intended pinch into a seek, pause or even a close.
            if (event.pointerType === 'touch' && event.target.tagName === 'VIDEO') return;
            keyboardControl = name === 'keydown' && event.target.closest('.tile, #windowTools') ? event.target : null;
            revealControls(event);
        });
    });
    // A touch browser may hit-test again between pointerup and click. Wait
    // until click so showing a close button under the finger cannot fire it.
    var tappedVideo = null;
    stage.addEventListener('pointerdown', function () { tappedVideo = null; }, true);
    stage.addEventListener('pointerup', function (event) {
        if (event.pointerType === 'touch' && event.target.tagName === 'VIDEO' && event.isPrimary) {
            tappedVideo = event.target;
        }
    });
    stage.addEventListener('click', function (event) {
        if (event.target !== tappedVideo) return;
        tappedVideo = null;
        if (stage.classList.contains('controls-hidden') || stage.classList.contains('toolbar-away')) {
            stage.classList.remove('toolbar-away');
            revealControls();
        } else hideControls();
    });
    // Native range controls can finish a drag outside the original tile.
    function finishSliderDrag(pointerId) {
        var drag = sliderPointers.get(pointerId);
        if (!sliderPointers.delete(pointerId)) return;
        if (drag.seeking && !Array.from(sliderPointers.values()).some(function (other) {
            return other.seeking && other.slot === drag.slot;
        })) {
            drag.slot.seekDragging = false;
            drag.slot.preview.hidden = true;
        }
        scheduleControlsIdle();
    }
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (name) {
        window.addEventListener(name, function (event) {
            finishSliderDrag(event.pointerId);
        }, true);
    });
    window.addEventListener('blur', function () {
        if (!sliderPointers.size && !keyboardControl) return;
        keyboardControl = null;
        sliderPointers.forEach(function (_, id) { finishSliderDrag(id); });
        scheduleControlsIdle();
    });
    // The first Tab may originate outside the player, after the controls faded.
    stage.addEventListener('focusin', function (event) {
        if (!sliderPointers.size && event.target.closest('.tile, #windowTools') && event.target.matches(':focus-visible')) {
            keyboardControl = event.target;
            stage.classList.remove('toolbar-away');
            revealControls();
        }
    });
    stage.addEventListener('focusout', function (event) {
        if (event.target !== keyboardControl) return;
        keyboardControl = null;
        scheduleControlsIdle();
    });
    if (layoutMode) layoutMode.addEventListener('change', function () {
        settings.playerLayout = layoutPreference(layoutMode.value);
        updateGrid();
        revealControls();
        // Save a default for future windows. Other open player windows keep
        // their own layout, for example on landscape and portrait monitors.
        chrome.storage.sync.set({ playerLayout: settings.playerLayout }).catch(function (error) {
            console.warn('[Emby Multi Window] 无法保存画面布局', error);
            showToast('布局已切换，但无法保存设置', 4800);
        });
    });
    function toggleFullscreen() {
        try {
            var exit = document.exitFullscreen || document.webkitExitFullscreen;
            var enter = stage.requestFullscreen || stage.webkitRequestFullscreen;
            var action = document.fullscreenElement || document.webkitFullscreenElement ?
                exit.call(document) : enter.call(stage, {navigationUI: 'hide'});
            // Apply the new geometry as soon as the fullscreen promise
            // settles. The browser may dispatch fullscreenchange a frame later.
            Promise.resolve(action).then(syncFullscreen).catch(function (error) {
                showToast(error.message || '无法进入全屏，请使用浏览器的全屏功能。', 4800);
            });
        } catch (error) {
            showToast('此浏览器无法进入全屏，请使用浏览器的全屏功能。', 4800);
        }
    }
    fullscreenButton.hidden = !(document.fullscreenEnabled || document.webkitFullscreenEnabled);
    fullscreenButton.addEventListener('click', toggleFullscreen);
    var fullscreenMode;
    function syncFullscreen() {
        var element = document.fullscreenElement || document.webkitFullscreenElement;
        // F11 can put the browser in fullscreen without a fullscreen element.
        var mode = element === stage ? 'player' : fullscreenDisplay?.matches ? 'browser' : 'window';
        if (fullscreenMode === mode) return;
        fullscreenMode = mode;
        stage.classList.toggle('is-fullscreen', mode !== 'window');
        updateGrid();
        var active = mode === 'player';
        fullscreenButton.textContent = active ? '⤢' : '⛶';
        fullscreenButton.title = active ? '退出全屏（Esc / F）' : '全屏（F / 双击画面）';
        fullscreenButton.setAttribute('aria-label', active ? '退出全屏' : '全屏');
        fullscreenButton.setAttribute('aria-pressed', String(active));
        revealControls();
    }
    document.addEventListener('fullscreenchange', syncFullscreen);
    document.addEventListener('webkitfullscreenchange', syncFullscreen);
    fullscreenDisplay?.addEventListener?.('change', syncFullscreen);
    stage.addEventListener('dblclick', function (event) {
        if (event.target === stage || event.target === grid || event.target.tagName === 'VIDEO') {
            event.preventDefault();
            toggleFullscreen();
        }
    });
    document.addEventListener('keydown', function (event) {
        if (event.key.toLowerCase() !== 'f' || event.repeat || event.ctrlKey || event.altKey || event.metaKey ||
            event.target.closest('input, select, textarea, [contenteditable="true"]')) { return; }
        event.preventDefault();
        toggleFullscreen();
    });
    function openExtensionWindow() {
        newWindowButton.disabled = true;
        chrome.runtime.sendMessage({
            type: 'EMBY_MULTIWINDOW_NEW_PLAYER'
        }).then(function (response) {
            if (!response || !response.ok) {
                throw new Error(response && response.error || '无法创建新的播放窗口。');
            }
            showToast('已新建播放窗口；后续视频将加入新窗口');
        }).catch(function (error) {
            showToast(error.message || '无法创建新的播放窗口。', 4800);
        }).finally(function () {
            newWindowButton.disabled = false;
        });
    }
    if (!web) { newWindowButton.addEventListener('click', openExtensionWindow); }
    window.addEventListener('error', function (event) {
        diagnosticLog('window-error', {
            message: event.message || '',
            filename: diagnosticSafeUrl(event.filename),
            line: event.lineno || 0,
            column: event.colno || 0,
            error: diagnosticError(event.error)
        }, 'error');
    });
    window.addEventListener('unhandledrejection', function (event) {
        diagnosticLog('unhandled-rejection', {
            error: diagnosticError(event.reason)
        }, 'error');
    });
    window.addEventListener('pagehide', function () {
        if (web) {
            slots.forEach(function (slot) { removeSlot(slot.id, true); });
            return;
        }
        diagnosticLog('player-pagehide', {
            slots: Array.from(slots.values()).map(diagnosticSlotState)
        });
        flushDiagnosticLogsOnPageHide();
    });
    function closeExtensionWindow() {
        slots.forEach(function (slot) {
            reportStopped(slot, true);
            destroyMedia(slot);
        });
    }
    if (!web) { window.addEventListener('beforeunload', closeExtensionWindow); }

    settingsReadyPromise = chrome.storage.sync.get({
        previewWidth: 280,
        controlsIdleSeconds: DEFAULT_CONTROLS_IDLE_MS / 1000,
        playerLayout: settings.playerLayout,
        defaultMuted: settings.defaultMuted,
        mediaCacheMode: 'memory',
        mediaCacheLimitMb: DEFAULT_MEDIA_CACHE_LIMIT_MB,
        mediaCacheLimitVersion: 0
    }).then(function (stored) {
        var migratedLimit = stored.mediaCacheLimitMb;
        var migration = Promise.resolve();
        if (!web && Number(stored.mediaCacheLimitVersion) < MEDIA_CACHE_LIMIT_VERSION &&
            Number(migratedLimit) === 256) {
            migratedLimit = DEFAULT_MEDIA_CACHE_LIMIT_MB;
        }
        if (!web && Number(stored.mediaCacheLimitVersion) < MEDIA_CACHE_LIMIT_VERSION) {
            migration = chrome.storage.sync.set({
                mediaCacheLimitMb: clampMediaCacheLimit(migratedLimit),
                mediaCacheLimitVersion: MEDIA_CACHE_LIMIT_VERSION
            }).catch(function (error) {
                console.warn('[Emby Multi Window] 无法保存缓存容量迁移', error);
            });
        }
        settings.previewWidth = Math.max(180,
            Math.min(520, Number(stored.previewWidth) || 280));
        document.documentElement.style.setProperty(
            '--preview-width',
            settings.previewWidth + 'px'
        );
        settings.controlsIdleMs = clampControlsIdleMs(
            stored.controlsIdleSeconds
        );
        settings.playerLayout = layoutPreference(stored.playerLayout);
        settings.defaultMuted = typeof stored.defaultMuted === 'boolean' ? stored.defaultMuted : touchPlayer;
        updateGrid();
        settings.mediaCacheMode = stored.mediaCacheMode === 'off' ?
            'off' : 'memory';
        settings.mediaCacheLimitMb = clampMediaCacheLimit(migratedLimit);
        return migration;
    });
    syncFullscreen();
    window.addEventListener('resize', function () {
        if (grid.dataset.layout !== currentLayout()) { updateGrid(); }
    });
    if (web) {
        window.EmbyMultiWindowPlayer = {
            add: async function (payload) {
                await settingsReadyPromise;
                return addPayload(payload);
            },
            items: function () {
                var tiles = Array.from(grid.querySelectorAll('.tile'));
                return Array.from(slots.values()).sort(function (a, b) {
                    return tiles.indexOf(a.tile) - tiles.indexOf(b.tile);
                }).map(function (slot) { return {id: slot.id, item: slot.item}; });
            },
            remove: function (id) { removeSlot(id); },
            clear: function () { slots.forEach(function (slot) { removeSlot(slot.id); }); },
            toast: showToast,
            canCache: canCache
        };
    } else {
        // Drop the old window's count when the player tab was reloaded.
        notifyPlayerChange();
        settingsReadyPromise.finally(function () { drainPending(); });
    }
})(document.body.dataset.multiWindow === 'web', typeof chrome !== 'undefined' ? chrome : null);

}
function runOptions() {
(function () {
    'use strict';

    var slider = document.getElementById('previewWidth');
    var output = document.getElementById('previewWidthValue');
    var sample = document.getElementById('previewSample');
    var controlsIdle = document.getElementById('controlsIdleSeconds');
    var defaultMuted = document.getElementById('defaultMuted');
    var touchDefault = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    var controlsIdleValue =
        document.getElementById('controlsIdleSecondsValue');
    var resetButton = document.getElementById('resetWindow');
    var siteInput = document.getElementById('siteInput');
    var addSiteButton = document.getElementById('addSite');
    var siteList = document.getElementById('siteList');
    var siteError = document.getElementById('siteError');
    var mediaCacheMode = document.getElementById('mediaCacheMode');
    var mediaCacheLimit = document.getElementById('mediaCacheLimitMb');
    var mediaCacheLimitValue = document.getElementById('mediaCacheLimitValue');
    var cacheLimitRow = document.getElementById('cacheLimitRow');
    var saved = document.getElementById('saved');
    var savedTimer = null;
    var allowedSites = [];
    var DEFAULT_MEDIA_CACHE_LIMIT_MB = 4096;
    var MIN_MEDIA_CACHE_LIMIT_MB = 256;
    var MAX_MEDIA_CACHE_LIMIT_MB = 16384;
    var MEDIA_CACHE_LIMIT_VERSION = 2;
    var DEFAULT_CONTROLS_IDLE_SECONDS = 2.5;
    var MIN_CONTROLS_IDLE_SECONDS = 0.5;
    var MAX_CONTROLS_IDLE_SECONDS = 30;
    var DEFAULT_ALLOWED_SITES = [
        'http://localhost',
        'https://localhost',
        'http://127.0.0.1',
        'https://127.0.0.1',
        'http://192.168.8.10:8096'
    ];

    function clampWidth(value) {
        return Math.max(180, Math.min(520, Math.round(Number(value) || 280)));
    }

    function render(value) {
        value = clampWidth(value);
        slider.value = String(value);
        output.value = value + ' px';
        sample.style.width = value + 'px';
    }

    function clampControlsIdleSeconds(value) {
        value = Number(value);
        if (!Number.isFinite(value)) {
            value = DEFAULT_CONTROLS_IDLE_SECONDS;
        }
        return Math.max(
            MIN_CONTROLS_IDLE_SECONDS,
            Math.min(
                MAX_CONTROLS_IDLE_SECONDS,
                Math.round(value * 2) / 2
            )
        );
    }

    function renderControlsIdle(value) {
        value = clampControlsIdleSeconds(value);
        controlsIdle.value = String(value);
        controlsIdleValue.value = String(value).replace(/\.0$/, '') + ' 秒';
    }

    function flashSaved(message) {
        saved.textContent = message || '设置已保存';
        saved.classList.add('visible');
        clearTimeout(savedTimer);
        savedTimer = setTimeout(function () {
            saved.classList.remove('visible');
        }, 1700);
    }

    function normalizeSite(value) {
        value = String(value || '').trim();
        if (!value) {
            throw new Error('请输入 Emby 服务器网址。');
        }
        if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
            value = 'http://' + value;
        }
        var url;
        try {
            url = new URL(value);
        } catch (error) {
            throw new Error('网址格式不正确。');
        }
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
            throw new Error('只支持 http:// 或 https:// 地址。');
        }
        if (!url.hostname || url.username || url.password) {
            throw new Error('请输入不包含账号密码的服务器地址。');
        }
        return url.protocol + '//' + url.hostname + (url.port ? ':' + url.port : '');
    }

    function saveSites(message) {
        return chrome.storage.sync.set({
            allowedSites: allowedSites.slice()
        }).then(function () {
            flashSaved(message || '网址列表已保存');
        });
    }

    function renderSites() {
        siteList.innerHTML = '';
        if (!allowedSites.length) {
            var empty = document.createElement('li');
            empty.className = 'site-empty';
            empty.textContent = '没有适配网址，扩展不会注入任何网页。';
            siteList.appendChild(empty);
            return;
        }
        allowedSites.forEach(function (site) {
            var item = document.createElement('li');
            var label = document.createElement('code');
            label.textContent = site;
            label.title = site;
            var remove = document.createElement('button');
            remove.type = 'button';
            remove.textContent = '移除';
            remove.setAttribute('aria-label', '移除 ' + site);
            remove.addEventListener('click', function () {
                allowedSites = allowedSites.filter(function (value) {
                    return value !== site;
                });
                renderSites();
                saveSites();
            });
            item.append(label, remove);
            siteList.appendChild(item);
        });
    }

    function addSite() {
        siteError.textContent = '';
        try {
            var site = normalizeSite(siteInput.value);
            if (allowedSites.includes(site)) {
                throw new Error('这个网址已经在列表中。');
            }
            allowedSites.push(site);
            allowedSites.sort();
            renderSites();
            siteInput.value = '';
            saveSites();
        } catch (error) {
            siteError.textContent = error.message;
        }
    }

    function clampCacheLimit(value) {
        return Math.max(MIN_MEDIA_CACHE_LIMIT_MB, Math.min(MAX_MEDIA_CACHE_LIMIT_MB,
            Math.round((Number(value) || DEFAULT_MEDIA_CACHE_LIMIT_MB) / 256) * 256));
    }

    function formatCacheLimit(value) {
        return value >= 1024 ? String(value / 1024) + ' GB' : value + ' MB';
    }

    function renderCacheSettings() {
        var limit = clampCacheLimit(mediaCacheLimit.value);
        mediaCacheLimit.value = String(limit);
        mediaCacheLimitValue.value = formatCacheLimit(limit);
        var disabled = mediaCacheMode.disabled || mediaCacheMode.value !== 'memory';
        mediaCacheLimit.disabled = disabled;
        cacheLimitRow.classList.toggle('is-disabled', disabled);
    }

    slider.addEventListener('input', function () {
        render(slider.value);
    });
    slider.addEventListener('change', function () {
        var value = clampWidth(slider.value);
        chrome.storage.sync.set({previewWidth: value}).then(function () {
            flashSaved();
        });
    });
    controlsIdle.addEventListener('input', function () {
        renderControlsIdle(controlsIdle.value);
    });
    controlsIdle.addEventListener('change', function () {
        var value = clampControlsIdleSeconds(controlsIdle.value);
        renderControlsIdle(value);
        chrome.storage.sync.set({controlsIdleSeconds: value}).then(function () {
            flashSaved('控件隐藏延迟已保存');
        });
    });
    defaultMuted.addEventListener('change', function () {
        var checked = defaultMuted.checked;
        chrome.storage.sync.set({defaultMuted: checked}).then(function () {
            flashSaved(checked ? '新画面将默认静音' : '新画面将默认开启声音');
        }).catch(function () {
            defaultMuted.checked = !checked;
            flashSaved('无法保存静音设置，请重试');
        });
    });
    resetButton.addEventListener('click', function () {
        chrome.storage.sync.set({
            windowWidth: 1100,
            windowHeight: 720
        }).then(function () {
            flashSaved('下次打开将使用默认窗口大小');
        });
    });
    addSiteButton.addEventListener('click', addSite);
    siteInput.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') {
            event.preventDefault();
            addSite();
        }
    });
    mediaCacheMode.addEventListener('change', function () {
        renderCacheSettings();
        chrome.storage.sync.set({
            mediaCacheMode: mediaCacheMode.value === 'off' ? 'off' : 'memory'
        }).then(function () {
            flashSaved('缓存方式已保存');
        });
    });
    mediaCacheLimit.addEventListener('input', renderCacheSettings);
    mediaCacheLimit.addEventListener('change', function () {
        var value = clampCacheLimit(mediaCacheLimit.value);
        renderCacheSettings();
        chrome.storage.sync.set({
            mediaCacheLimitMb: value,
            mediaCacheLimitVersion: MEDIA_CACHE_LIMIT_VERSION
        }).then(function () {
            flashSaved('缓存容量已保存');
        });
    });

    chrome.storage.sync.get({
        defaultMuted: touchDefault,
        previewWidth: 280,
        controlsIdleSeconds: DEFAULT_CONTROLS_IDLE_SECONDS,
        allowedSites: DEFAULT_ALLOWED_SITES,
        mediaCacheMode: 'memory',
        clipCacheQuality: null, // Only read the retired setting for migration.
        mediaCacheLimitMb: DEFAULT_MEDIA_CACHE_LIMIT_MB,
        mediaCacheLimitVersion: 0
    }).then(function (settings) {
        if (settings.clipCacheQuality != null) {
            chrome.storage.sync.remove('clipCacheQuality').catch(function (error) {
                console.warn('[Emby Multi Window] 无法清理旧版缓存画质设置', error);
            });
        }
        var migratedLimit = settings.mediaCacheLimitMb;
        if (Number(settings.mediaCacheLimitVersion) < MEDIA_CACHE_LIMIT_VERSION &&
            Number(migratedLimit) === 256) {
            migratedLimit = DEFAULT_MEDIA_CACHE_LIMIT_MB;
        }
        if (Number(settings.mediaCacheLimitVersion) < MEDIA_CACHE_LIMIT_VERSION) {
            chrome.storage.sync.set({
                mediaCacheLimitMb: clampCacheLimit(migratedLimit),
                mediaCacheLimitVersion: MEDIA_CACHE_LIMIT_VERSION
            }).catch(function (error) {
                console.warn('[Emby Multi Window] 无法保存缓存容量迁移', error);
            });
        }
        defaultMuted.checked = typeof settings.defaultMuted === 'boolean' ? settings.defaultMuted : touchDefault;
        render(settings.previewWidth);
        renderControlsIdle(settings.controlsIdleSeconds);
        allowedSites = Array.isArray(settings.allowedSites) ?
            settings.allowedSites.slice() : DEFAULT_ALLOWED_SITES.slice();
        renderSites();
        mediaCacheMode.value = settings.mediaCacheMode === 'off' ?
            'off' : 'memory';
        // MP4 clips use local Blob URLs even when the browser has no Media Source support.
        var originalSupported = typeof window.Blob === 'function' &&
            typeof window.URL.createObjectURL === 'function';
        var mse = window.ManagedMediaSource || window.MediaSource;
        var hlsSupported = typeof Hls !== 'undefined' && Hls ? Hls.isSupported() :
            mse && mse.isTypeSupported && mse.isTypeSupported('video/mp4; codecs="avc1.42E01E"');
        if (!originalSupported && !hlsSupported) {
            document.getElementById('cacheNote').textContent = '当前浏览器无法缓存片段。若需要在线循环，请手动关闭缓存。';
        } else if (!hlsSupported) {
            document.getElementById('cacheNote').textContent = '当前浏览器只支持缓存兼容的 MP4 原片片段。未缓存成功时只播放一遍。';
        } else if (!originalSupported) {
            document.getElementById('cacheNote').textContent = '当前浏览器仅支持 HLS 片段缓存，需要 Emby 转码权限。';
        }
        mediaCacheLimit.value = String(clampCacheLimit(migratedLimit));
        renderCacheSettings();
    });
})();

}
function runEntry() {
(function () {
    'use strict';

    if (window.__embyMultiWindowLoaded) {
        return;
    }
    window.__embyMultiWindowLoaded = true;

    var VERSION = '0.8.4';
    var READY_RETRY_MS = 700;
    var MODULE_ROOT = './modules/';
    var SEGMENT_STORAGE_KEY = 'embySegmentLoop.v1';
    var launcher = null;
    var toast = null;
    var toastTimer = null;
    var readyAttempts = 0;
    var launcherTimer = null;
    var launcherObserver = null;
    var detailRequests = new WeakMap();
    var playbackManagerPromise = null;
    var apiClientClassPromise = null;
    var profileBuilderPromise = null;
    var pending = new Map();

    function log() {
        var args = Array.prototype.slice.call(arguments);
        args.unshift('[Emby Multi Window]');
        console.log.apply(console, args);
    }

    function warn() {
        var args = Array.prototype.slice.call(arguments);
        args.unshift('[Emby Multi Window]');
        console.warn.apply(console, args);
    }

    function moduleDefault(module) {
        return module && (module.default || module);
    }

    function importModule(path) {
        if (!window.Emby || typeof window.Emby.importModule !== 'function') {
            return Promise.reject(new Error('Emby 模块加载器不可用。'));
        }
        return window.Emby.importModule(path).then(moduleDefault);
    }

    function getPlaybackManager() {
        if (!playbackManagerPromise) {
            playbackManagerPromise = importModule('playbackManager').catch(function () {
                return importModule(MODULE_ROOT + 'common/playback/playbackmanager.js');
            }).catch(function (error) {
                playbackManagerPromise = null;
                throw error;
            });
        }
        return playbackManagerPromise;
    }

    function getApiClientClass() {
        if (!apiClientClassPromise) {
            apiClientClassPromise = importModule(MODULE_ROOT + 'emby-apiclient/apiclient.js')
                .catch(function (error) {
                    apiClientClassPromise = null;
                    throw error;
                });
        }
        return apiClientClassPromise;
    }

    function getProfileBuilder() {
        if (!profileBuilderPromise) {
            profileBuilderPromise = importModule(MODULE_ROOT + 'browserdeviceprofile.js')
                .catch(function (error) {
                    profileBuilderPromise = null;
                    throw error;
                });
        }
        return profileBuilderPromise;
    }

    function randomId(prefix) {
        var value;
        if (crypto && typeof crypto.randomUUID === 'function') {
            value = crypto.randomUUID().replace(/-/g, '');
        } else {
            var bytes = new Uint8Array(16);
            crypto.getRandomValues(bytes);
            value = Array.prototype.map.call(bytes, function (byte) {
                return byte.toString(16).padStart(2, '0');
            }).join('');
        }
        return prefix + value;
    }

    function showToast(message, duration) {
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'emby-multiwindow-toast';
            toast.setAttribute('role', 'status');
        }
        mountOverlay(toast);
        toast.textContent = message;
        toast.classList.add('is-visible');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () {
            toast.classList.remove('is-visible');
        }, duration || 3400);
    }

    function isVideoItem(item) {
        return !!item && (item.MediaType === 'Video' ||
            ['Movie', 'Episode', 'Video', 'MusicVideo', 'Trailer', 'Program'].includes(item.Type));
    }

    function getDisplayName(item) {
        var parts = [];
        if (item.SeriesName) {
            parts.push(item.SeriesName);
        }
        if (item.ParentIndexNumber != null && item.IndexNumber != null) {
            parts.push('S' + String(item.ParentIndexNumber).padStart(2, '0') +
                'E' + String(item.IndexNumber).padStart(2, '0'));
        }
        if (item.Name && !parts.includes(item.Name)) {
            parts.push(item.Name);
        }
        return parts.join(' · ') || item.Name || item.Id || '未知视频';
    }

    function normalizeSegment(segment, index) {
        return {
            id: String(segment.id || segment.Id || index + 1),
            name: segment.name || segment.Name || ('片段 ' + (index + 1)),
            startMs: Math.max(0, Number(segment.startMs != null ? segment.startMs : segment.StartMs) || 0),
            endMs: Math.max(0, Number(segment.endMs != null ? segment.endMs : segment.EndMs) || 0),
            order: Number(segment.order != null ? segment.order : segment.Order) || index + 1
        };
    }

    function getLocalSegments(itemId) {
        try {
            var state = JSON.parse(localStorage.getItem(SEGMENT_STORAGE_KEY)) || {};
            return (state.items && state.items[itemId] || []).map(normalizeSegment)
                .filter(function (segment) {
                    return segment.endMs > segment.startMs;
                });
        } catch (error) {
            return [];
        }
    }

    function getCurrentPlaybackContext() {
        return getPlaybackManager().then(function (playbackManager) {
            var item = playbackManager.currentItem && playbackManager.currentItem();
            var player = playbackManager.getCurrentPlayer && playbackManager.getCurrentPlayer();
            var mediaSource = playbackManager.currentMediaSource &&
                playbackManager.currentMediaSource(player);
            var positionTicks = 0;
            try {
                // Both manager methods in Emby Web 4.9 return ticks, unlike video.currentTime.
                positionTicks = playbackManager.getCurrentTicks ?
                    playbackManager.getCurrentTicks(player) : playbackManager.currentTime(player);
            } catch (error) {
                warn('读取原播放器进度失败。', error);
            }
            if (!isVideoItem(item)) {
                throw new Error('请先在 Emby 中播放一个视频。');
            }
            return {
                playbackManager: playbackManager,
                player: player,
                item: item,
                mediaSource: mediaSource,
                positionTicks: Number.isFinite(Number(positionTicks)) ? Math.max(0, Math.round(positionTicks)) : 0
            };
        });
    }

    function createSlotApiClient(baseClient, ApiClientClass) {
        var deviceId = randomId('emby-multiwindow-');
        var deviceName = (baseClient.deviceName && baseClient.deviceName()) || 'Chrome';
        var client = new ApiClientClass(
            baseClient.serverAddress(),
            'Emby Multi Window',
            VERSION,
            deviceName + ' Multi Window',
            deviceId,
            window.devicePixelRatio || 1
        );
        if (typeof client.serverInfo === 'function' && typeof baseClient.serverInfo === 'function') {
            client.serverInfo(baseClient.serverInfo());
        }
        client.setAuthenticationInfo({
            UserId: baseClient.getCurrentUserId(),
            AccessToken: baseClient.accessToken()
        });
        client.enableAutomaticNetworking = false;
        return client;
    }

    function getFreshItem(client, item) {
        return client.getItem(client.getCurrentUserId(), item.Id, {
            Fields: 'MediaSources,MediaStreams,Path,ProviderIds,Overview,Chapters',
            EnableImages: false
        }).catch(function () {
            return item;
        });
    }

    function canBrowserPlayMediaSource(source) {
        var streams = source.MediaStreams || [];
        var videoStream = streams.find(function (stream) {
            return stream.Type === 'Video';
        }) || {};
        var codec = String(videoStream.Codec || '').toLowerCase();
        var container = String(source.Container || '').toLowerCase();
        var profile = String(videoStream.Profile || '').toLowerCase();
        var pixelFormat = String(videoStream.PixelFormat || '').toLowerCase();
        var bitDepth = Number(videoStream.BitDepth) || 0;
        var width = Number(videoStream.Width) || 0;
        var height = Number(videoStream.Height) || 0;
        var frameRate = Number(videoStream.RealFrameRate ||
            videoStream.AverageFrameRate) || 0;
        var level = Number(videoStream.Level) || 0;
        var levelCode = level > 0 && level < 10 ? level * 10 : level;
        var bitrate = Number(videoStream.BitRate || source.Bitrate) || 0;
        var mime;
        if (codec === 'hevc' || codec === 'h265') {
            return false;
        }
        if (codec === 'h264' || codec === 'avc') {
            if (bitDepth > 8 || /high\s*10|high\s*4:|4:4:4/.test(profile) ||
                (pixelFormat && !/^(yuvj?420p|nv12)$/.test(pixelFormat)) ||
                levelCode > 52 ||
                (width && height && width * height > 3840 * 2160) ||
                frameRate > 60 || bitrate > 40000000) {
                return false;
            }
            mime = 'video/mp4; codecs="avc1.42E01E"';
        } else if (codec === 'vp9') {
            mime = 'video/webm; codecs="vp9"';
        } else if (codec === 'av1') {
            mime = 'video/mp4; codecs="av01.0.05M.08"';
        } else if (container === 'webm') {
            mime = 'video/webm';
        } else if (['mp4', 'm4v', 'mov'].includes(container)) {
            mime = 'video/mp4';
        } else {
            return false;
        }
        return document.createElement('video').canPlayType(mime) !== '';
    }

    function requestPlaybackInfo(client, item, profile, context) {
        var options = {
            UserId: client.getCurrentUserId(),
            StartTimeTicks: context.positionTicks || 0,
            IsPlayback: true,
            AutoOpenLiveStream: true,
            // Always ask Emby for an HLS-capable path. The original file URL
            // is built separately so the player window can choose either one.
            EnableDirectPlay: false,
            EnableDirectStream: false,
            // The visible pane still opens the original file directly. The HLS
            // path exists specifically for a cached loop, so it must have
            // encoder-created keyframes at the HLS boundaries. Stream-copying
            // long-GOP H.264 can produce (for example) 10.4 seconds of media in
            // a playlist entry advertised as 6 seconds, shifting the cached
            // content away from the segment timestamps selected on the MP4.
            AllowVideoStreamCopy: false,
            AllowAudioStreamCopy: true
        };
        // Preserve the active playback and device limits. Omitting the
        // negotiated bitrate can cause Emby to fall back to 8 Mbps.
        var deviceLimit = Number(profile && profile.MaxStreamingBitrate);
        var activeLimit = Number(context.mediaSource && context.mediaSource.MaxStreamingBitrate);
        options.MaxStreamingBitrate = deviceLimit > 0 ? deviceLimit : 200000000;
        if (activeLimit > 0) options.MaxStreamingBitrate = Math.min(options.MaxStreamingBitrate, activeLimit);
        if (context.mediaSource && context.mediaSource.Id) {
            options.MediaSourceId = context.mediaSource.Id;
        }
        if (context.mediaSource && context.mediaSource.DefaultAudioStreamIndex != null) {
            options.AudioStreamIndex = context.mediaSource.DefaultAudioStreamIndex;
        }
        if (context.mediaSource && context.mediaSource.DefaultSubtitleStreamIndex != null) {
            options.SubtitleStreamIndex = context.mediaSource.DefaultSubtitleStreamIndex;
        }
        return client.getPlaybackInfo(item.Id, options, profile);
    }

    function chooseMediaSource(playbackInfo, preferredId) {
        var sources = playbackInfo && playbackInfo.MediaSources || [];
        if (!sources.length) {
            throw new Error((playbackInfo && playbackInfo.ErrorCode) ||
                '服务器没有返回可播放媒体源。');
        }
        return sources.find(function (source) {
            return preferredId && source.Id === preferredId;
        }) || sources.find(function (source) {
            return source.DirectStreamUrl;
        }) || sources.find(function (source) {
            return source.TranscodingUrl;
        }) || sources[0];
    }

    function appendParams(url, params) {
        var parsed = new URL(url, location.href);
        Object.keys(params).forEach(function (key) {
            var value = params[key];
            if (value != null && value !== '' && !parsed.searchParams.has(key)) {
                parsed.searchParams.set(key, value);
            }
        });
        return parsed.href;
    }

    function authenticatedUrl(client, path, extra) {
        return appendParams(client.getUrl(path), Object.assign({
            api_key: client.accessToken(),
            DeviceId: client.deviceId()
        }, extra || {}));
    }

    function forceCompatibleTranscodeUrl(url) {
        var compatibleUrl = new URL(url, location.href);
        Array.from(compatibleUrl.searchParams.keys()).forEach(function (key) {
            if (key.toLowerCase() === 'allowvideostreamcopy') {
                compatibleUrl.searchParams.delete(key);
            }
        });
        compatibleUrl.searchParams.set('VideoCodec', 'h264');
        compatibleUrl.searchParams.set('AllowVideoStreamCopy', 'false');
        compatibleUrl.searchParams.set('h264-profile', 'high,main,baseline');
        compatibleUrl.searchParams.set('h264-level', '52');
        compatibleUrl.searchParams.set('SegmentContainer', 'ts');
        compatibleUrl.searchParams.set('TranscodeReasons', 'VideoCodecNotSupported');
        return compatibleUrl.href;
    }

    function buildCacheStreamInfo(client, source, playbackInfo) {
        if (!source.TranscodingUrl) {
            return null;
        }
        var playSessionId = playbackInfo.PlaySessionId || randomId('window-session-');
        var streamUrl = /^https?:/i.test(source.TranscodingUrl) ?
            source.TranscodingUrl : client.getUrl(source.TranscodingUrl);
        // Cache streams must be timestamp-accurate even when the browser can
        // direct-play the source. Long-GOP stream copy makes Emby's nominal
        // HLS durations diverge from the TS presentation timestamps.
        streamUrl = forceCompatibleTranscodeUrl(streamUrl);
        return {
            url: appendParams(streamUrl, {
                api_key: client.accessToken(),
                DeviceId: client.deviceId(),
                MediaSourceId: source.Id,
                PlaySessionId: playSessionId
            }),
            playMethod: 'Transcode',
            playSessionId: playSessionId,
            isHls: /\.m3u8(?:$|[?#])/i.test(streamUrl) ||
                String(source.TranscodingSubProtocol || '').toLowerCase() === 'hls'
        };
    }

    function getVideoStream(source) {
        return (source.MediaStreams || []).find(function (stream) {
            return stream.Type === 'Video';
        }) || {};
    }

    function buildDirectStreamInfo(client, item, source, session) {
        var videoStream = getVideoStream(source);
        var codec = String(videoStream.Codec || '').toLowerCase();
        var container = String(source.Container || '').toLowerCase().replace('m4v', 'mp4');
        var nativeContainer = (
            ['mp4', 'mov'].includes(container) &&
            ['h264', 'avc', 'hevc', 'h265', 'av1'].includes(codec)
        ) || (
            container === 'webm' &&
            ['vp9', 'av1'].includes(codec)
        );
        if (!nativeContainer) {
            return null;
        }
        var playSessionId = typeof session === 'string' ?
            session : session && session.playSessionId;
        playSessionId = playSessionId || randomId('window-session-');
        var path = 'Videos/' + encodeURIComponent(item.Id) +
            '/original.' + encodeURIComponent(container);
        return {
            url: appendParams(client.getUrl(path), {
                api_key: client.accessToken(),
                DeviceId: client.deviceId(),
                MediaSourceId: source.Id,
                PlaySessionId: playSessionId,
                Static: 'true'
            }),
            playMethod: 'DirectPlay',
            playSessionId: playSessionId,
            isHls: false,
            nativeTrial: true
        };
    }

    function buildPayload(client, item, source, directStream, cacheStream, context) {
        var stream = cacheStream || directStream;
        var auth = {
            PlaySessionId: stream.playSessionId
        };
        return {
            requestId: randomId('request-'),
            item: JSON.parse(JSON.stringify(item)),
            mediaSource: JSON.parse(JSON.stringify(source)),
            stream: stream,
            directStream: directStream || null,
            cacheStream: cacheStream || null,
            // Kept for payload compatibility with an already-open 0.4.x player.
            fallbackStream: directStream && cacheStream ? cacheStream : null,
            startPositionTicks: Math.max(0, Number(context.positionTicks) || 0),
            localSegments: getLocalSegments(item.Id),
            endpoints: {
                reportStart: authenticatedUrl(client, 'Sessions/Playing'),
                reportProgress: authenticatedUrl(client, 'Sessions/Playing/Progress'),
                reportStopped: authenticatedUrl(client, 'Sessions/Playing/Stopped'),
                stopEncoding: authenticatedUrl(client, 'Videos/ActiveEncodings/Delete', auth),
                segments: authenticatedUrl(client,
                    'SegmentLoop/Segments/' + encodeURIComponent(item.Id)),
                thumbnailSet: authenticatedUrl(client,
                    'Items/' + encodeURIComponent(item.Id) + '/ThumbnailSet', {
                        MediaSourceId: source.Id,
                        Width: 400
                    }),
                thumbnailImage: authenticatedUrl(client,
                    'Items/' + encodeURIComponent(item.Id) + '/Images/Thumbnail', {
                        MediaSourceId: source.Id
                    })
            }
        };
    }

    function preparePayload(context) {
        if (!isVideoItem(context.item)) {
            return Promise.reject(new Error('当前详情项目不是可播放视频。'));
        }
        var baseClient = window.ApiClient;
        if (!baseClient || !baseClient.isLoggedIn || !baseClient.isLoggedIn()) {
            return Promise.reject(new Error('Emby 尚未登录或 ApiClient 不可用。'));
        }
        return Promise.all([getApiClientClass(), getProfileBuilder()]).then(function (modules) {
            var client = createSlotApiClient(baseClient, modules[0]);
            return getFreshItem(client, context.item).then(function (item) {
                context.item = item;
                return Promise.resolve(modules[1]({item: item})).then(function (profile) {
                    return requestPlaybackInfo(client, item, profile, context);
                }).then(function (playbackInfo) {
                    var source = chooseMediaSource(
                        playbackInfo,
                        context.mediaSource && context.mediaSource.Id
                    );
                    var cacheStream = buildCacheStreamInfo(
                        client,
                        source,
                        playbackInfo
                    );
                    var directStream = buildDirectStreamInfo(
                        client,
                        item,
                        source,
                        cacheStream && cacheStream.playSessionId ||
                            playbackInfo.PlaySessionId
                    );
                    if (!cacheStream && !directStream) {
                        throw new Error('当前媒体源没有可用的缓存流或浏览器直连流。');
                    }
                    return buildPayload(
                        client,
                        item,
                        source,
                        directStream,
                        cacheStream,
                        context
                    );
                });
            });
        });
    }

    function pauseOriginal(context) {
        try {
            var manager = context.playbackManager;
            if (!context.player || !manager) { return; }
            // Preparing the new playback request can outlive a track change.
            var current = manager.currentItem();
            if (current && String(current.Id) === String(context.item.Id) &&
                manager.getCurrentPlayer() === context.player && manager.isPlaying(context.player)) {
                manager.pause(context.player);
            }
        } catch (error) {
            warn('暂停原播放器失败。', error);
        }
    }

    function queueContext(contextOrReader, trigger, openInNewWindow) {
        var preparedWindow = null;
        try {
            preparedWindow = window.__embyMultiWindowPrepareWindow ?
                window.__embyMultiWindowPrepareWindow(!!openInNewWindow, contextOrReader?.item?.Id) : null;
        } catch (error) {
            showToast(error.message || '无法打开多画面窗口。', 4800);
            return;
        }
        if (trigger) {
            trigger.disabled = true;
        }
        Promise.resolve().then(function () {
            return typeof contextOrReader === 'function' ? contextOrReader() : contextOrReader;
        }).then(function (context) {
            return preparePayload(context).then(function (payload) {
                payload.openInNewWindow = !!openInNewWindow;
                // A queued request can still be rejected by a full player.
                payload.confirmJoin = !!context.player;
                if (preparedWindow) { payload.targetPlayerId = preparedWindow; }
                pending.set(payload.requestId, {context: context, trigger: trigger});
                window.postMessage({
                    source: 'emby-multiwindow-page',
                    type: 'ADD_VIDEO',
                    payload: payload
                }, location.origin);
            });
        }).catch(function (error) {
            if (trigger && trigger.isConnected) {
                trigger.disabled = false;
            }
            warn(error);
            showToast(error && error.message ? error.message : '加入多画面失败。', 4800);
        });
    }

    function onBridgeResult(event) {
        var data = event.data;
        if (event.source !== window || !data || data.source !== 'emby-multiwindow-extension' ||
            data.type !== 'ADD_VIDEO_RESULT') {
            return;
        }
        var request = pending.get(data.requestId);
        if (!request) {
            return;
        }
        pending.delete(data.requestId);
        if (request.trigger && request.trigger.isConnected) {
            request.trigger.disabled = false;
        }
        if (data.ok) {
            pauseOriginal(request.context);
            showToast('已发送到多画面窗口：' + getDisplayName(request.context.item));
        } else {
            showToast(data.error || '多画面窗口没有接收视频。', 4800);
        }
    }

    function detailContext(item) {
        return {
            playbackManager: null,
            player: null,
            item: item,
            mediaSource: null,
            positionTicks: Math.max(0,
                Number(item && item.UserData && item.UserData.PlaybackPositionTicks) || 0)
        };
    }

    function renderDetailButton(view, item) {
        if (!view || !view.querySelector) {
            return;
        }
        var host = view.querySelector('.mainDetailButtons');
        if (!host) {
            return;
        }
        var button = host.querySelector('.emby-multiwindow-detail-button');
        if (!isVideoItem(item)) {
            if (button) { button.remove(); }
            return;
        }
        if (!button) {
            button = document.createElement('button');
            button.type = 'button';
            button.className = 'emby-multiwindow-detail-button raised detailButton';
            button.title = '满四路自动新建窗口，按住 Shift 可随时新建';
            button.innerHTML = '<span class="emby-multiwindow-icon">▦</span>' +
                '<span>加入更多画面</span>';
            button.addEventListener('click', function (event) {
                event.preventDefault();
                event.stopPropagation();
                var routeId = routeItemId();
                if (routeId && String(button.embyMultiWindowItem.Id) !== routeId) {
                    scanDetailButtons();
                    return;
                }
                if (button.embyMultiWindowItem) {
                    queueContext(
                        detailContext(button.embyMultiWindowItem),
                        button,
                        event.shiftKey
                    );
                }
            });
            host.appendChild(button);
        }
        button.embyMultiWindowItem = item;
    }

    function onItemShow(event) {
        var item = event.detail && event.detail.item;
        var view = event.target && event.target.closest ?
            event.target.closest('.itemView') : null;
        view = view || event.target;
        if (view && item) { view.embyMultiWindowItem = item; }
        renderDetailButton(view, item);
    }

    function routeItemId() {
        var match = location.href.match(/[?&#](?:id|itemid)=([^&#]+)/i);
        try { return match ? decodeURIComponent(match[1]) : null; }
        catch (_) { return null; }
    }

    function scanDetailButtons() {
        document.querySelectorAll('.mainDetailButtons').forEach(function (host) {
            if (!host.isConnected || !host.getClientRects().length) { return; }
            var view = host.closest('.itemView') || host.parentElement;
            if (!view) { return; }
            var itemId = routeItemId() || view.getAttribute('data-itemid');
            var item = view.embyMultiWindowItem;
            if (item && (!itemId || String(item.Id) === String(itemId))) {
                renderDetailButton(view, item);
                return;
            }
            var button = host.querySelector('.emby-multiwindow-detail-button');
            if (button && itemId && String(button.embyMultiWindowItem.Id) !== String(itemId)) { button.remove(); }
            var client = window.ApiClient;
            if (!itemId || !client || typeof client.getItem !== 'function' ||
                typeof client.getCurrentUserId !== 'function' || !client.getCurrentUserId()) { return; }
            var previous = detailRequests.get(host);
            if (previous && previous.id === itemId && (previous.pending || Date.now() - previous.time < 5000)) { return; }
            var request = {id: itemId, pending: true, time: Date.now()};
            var route = location.href;
            detailRequests.set(host, request);
            Promise.resolve().then(function () {
                return client.getItem(client.getCurrentUserId(), itemId);
            }).then(function (loaded) {
                if (detailRequests.get(host) !== request || !host.isConnected ||
                    !host.getClientRects().length || location.href !== route) { return; }
                view.embyMultiWindowItem = loaded;
                renderDetailButton(view, loaded);
            }).catch(function (error) {
                warn('读取详情页视频失败。', error);
            }).finally(function () { request.pending = false; request.time = Date.now(); });
        });
    }

    function hasVisiblePlaybackVideo() {
        return Array.prototype.some.call(document.querySelectorAll('video'), function (video) {
            return video.isConnected && video.getClientRects().length > 0 &&
                (video.currentSrc || video.src || video.readyState > 0);
        });
    }

    function mountOverlay(node) {
        // Only descendants of the fullscreen container appear in the top layer.
        var full = document.fullscreenElement || document.webkitFullscreenElement;
        var host = full && full !== document.documentElement && full.querySelector('video') ? full : document.body;
        if (host && node.parentNode !== host) { host.appendChild(node); }
    }

    function updateLauncherVisibility() {
        if (launcher) {
            mountOverlay(launcher);
            if (toast) { mountOverlay(toast); }
            launcher.hidden = !hasVisiblePlaybackVideo();
        }
        scanDetailButtons();
    }

    function scheduleLauncherUpdate() {
        clearTimeout(launcherTimer);
        launcherTimer = setTimeout(updateLauncherVisibility, 120);
    }

    function createLauncher() {
        launcher = document.createElement('button');
        launcher.id = 'emby-multiwindow-launcher';
        launcher.type = 'button';
        launcher.hidden = true;
        launcher.title = '满四路自动新建窗口，按住 Shift 可随时新建';
        launcher.innerHTML = '<span class="emby-multiwindow-icon">▦</span>' +
            '<span>加入多画面</span>';
        launcher.addEventListener('click', function (event) {
            event.preventDefault();
            event.stopPropagation();
            queueContext(getCurrentPlaybackContext, launcher, event.shiftKey);
        });
        updateLauncherVisibility();
    }

    function initializeWhenReady() {
        if (document.body && window.Emby && typeof window.Emby.importModule === 'function' &&
            window.ApiClient && typeof window.ApiClient.getPlaybackInfo === 'function') {
            createLauncher();
            document.addEventListener('itemshow', onItemShow);
            document.addEventListener('fullscreenchange', updateLauncherVisibility);
            document.addEventListener('webkitfullscreenchange', updateLauncherVisibility);
            launcherObserver = new MutationObserver(scheduleLauncherUpdate);
            launcherObserver.observe(document.body, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['class', 'src']
            });
            window.addEventListener('hashchange', scheduleLauncherUpdate);
            setInterval(updateLauncherVisibility, 2000);
            log('Extension initialized.');
            return;
        }
        readyAttempts += 1;
        setTimeout(initializeWhenReady, readyAttempts < 90 ? READY_RETRY_MS : 3000);
    }

    if (window.__embyMultiWindowTestMode) {
        window.__embyMultiWindowCodecTest = {
            canPlay: canBrowserPlayMediaSource,
            forceTranscodeUrl: forceCompatibleTranscodeUrl,
            buildCacheStream: buildCacheStreamInfo,
            buildDirectTrial: buildDirectStreamInfo
        };
    }

    window.addEventListener('message', onBridgeResult);
    initializeWhenReady();
})();

}
// Bundled by tools/build-userscript.cjs inside a private userscript scope.
const namespace = 'embyMultiWindow.userscript.';
const listeners = [];
const runtimeListeners = [];
function newId() {
    if (typeof crypto.randomUUID === 'function') { return crypto.randomUUID(); }
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}
const playerId = new URL(location.href).searchParams.get('embyMultiWindowId') || newId();
const mode = new URL(location.href).searchParams.get('embyMultiWindow');
const localWindows = new Map();
const pendingJoins = new Map();
const joinTimeoutMs = 25000;
const requestKey = id => namespace + 'request.embyMultiWindow.pending.' + id;
let workerUrl = null;
let entryActivated = false;
let panes = [];
const extraWindow = mode === 'player' && !!getStored('window.' + playerId, null)?.extraWindow;

function getStored(key, fallback) { return GM_getValue(namespace + key, fallback); }
function setStored(key, value) { GM_setValue(namespace + key, value); }
function readSettings() { return getStored('settings', {}); }
function siteAllowed(url) {
    const defaults = ['http://localhost', 'https://localhost', 'http://127.0.0.1', 'https://127.0.0.1', 'http://192.168.8.10:8096'];
    return (readSettings().allowedSites || defaults).some(site => {
        try {
            const configured = new URL(site), page = new URL(url);
            return configured.protocol === page.protocol && (!configured.port || configured.port === page.port) &&
                (configured.hostname === page.hostname || configured.hostname.startsWith('*.') &&
                    (page.hostname === configured.hostname.slice(2) || page.hostname.endsWith(configured.hostname.slice(1))));
        } catch (_) { return false; }
    });
}

function popupUrl(kind, id) {
    const url = new URL(location.href);
    url.searchParams.set('embyMultiWindow', kind);
    url.searchParams.set('embyMultiWindowId', id);
    url.hash = '';
    return url.href;
}

function playerAvailable(id) {
    if (!id) { return false; }
    const popup = localWindows.get(id);
    if (popup && popup.closed) {
        localWindows.delete(id);
        GM_deleteValue(namespace + 'window.' + id);
        return false;
    }
    const entry = getStored('window.' + id, null);
    // An open local tab can have its heartbeat throttled in the background.
    // A missing record means pagehide ran (e.g. the player navigated away).
    return !!entry && ((popup && !entry.opening) || Date.now() - entry.seen < 15000);
}

function needsWindow(id, itemId) {
    const occupied = getStored('window.' + id, null)?.panes || [];
    if (itemId != null && occupied.some(pane =>
        pane.origin === location.origin && pane.itemId === String(itemId))) return false;
    const requests = new Set(occupied.map(pane => pane.requestId));
    for (const key of GM_listValues()) {
        if (!key.startsWith(namespace + 'request.')) continue;
        const request = GM_getValue(key);
        if (request?.targetWindowId !== id) continue;
        if (Date.now() - request.created <= (request.payload?.confirmJoin ? joinTimeoutMs : 120000)) {
            requests.add(request.payload.requestId);
        }
    }
    return requests.size >= 4;
}

function prepareWindow(newWindow, kind = 'player', itemId) {
    const active = getStored('activePlayer', null);
    const hasPlayer = kind === 'player' && playerAvailable(active);
    if (hasPlayer && !newWindow && !needsWindow(active, itemId)) {
        const popup = localWindows.get(active);
        if (popup) { popup.focus(); }
        else { setStored('focusSignal', {id: active, nonce: newId()}); }
        return active;
    }
    const id = newId();
    const settings = readSettings();
    // Called synchronously by the click handler, before PlaybackInfo awaits.
    const popup = window.open(popupUrl(kind, id), 'emby-multiwindow-' + id,
        'popup=yes,width=' + (settings.windowWidth || 1100) + ',height=' + (settings.windowHeight || 720));
    if (!popup) { throw new Error('弹窗被拦截，请允许此 Emby 网站打开弹窗。'); }
    if (kind === 'player') {
        // Reserve the id before the first heartbeat, including for other tabs.
        localWindows.set(id, popup);
        setStored('window.' + id, {seen: Date.now(), origin: location.origin, opening: true, extraWindow: hasPlayer});
        setStored('activePlayer', id);
    }
    popup.focus();
    return id;
}

// GM exposes the raw header block, including headers a fetch Response would
// normally hide. Only copy metadata used to identify and validate media.
function gmMediaHeaders(raw) {
    const headers = new Headers();
    for (const line of (raw || '').split(/\r?\n/)) {
        const match = /^(accept-ranges|content-(?:range|length|type|encoding)|etag|last-modified):\s*(.*)$/i.exec(line);
        if (match) headers.set(match[1], match[2]);
    }
    return headers;
}

function gmFetch(url, options = {}) {
    return new Promise((resolve, reject) => {
        const headers = new Headers(options.headers || {});
        const ranged = headers.has('range');
        const limit = options.maxResponseBytes;
        if (limit != null && (!Number.isSafeInteger(limit) || limit < 0)) {
            throw new RangeError('无效的下载大小上限');
        }
        let request, done = false, cancelled = false;
        const signal = options.signal;
        function finish(error, response) {
            if (done) return;
            done = true;
            signal?.removeEventListener('abort', abort);
            if (error) reject(error);
            else resolve(response);
        }
        function cancel(error) {
            if (done) return;
            cancelled = true;
            // GM can synchronously fire onabort. Preserve the reason for rejecting.
            finish(error);
            request?.abort();
        }
        function abort() { cancel(new DOMException('Aborted', 'AbortError')); }
        if (signal?.aborted) return abort();

        // Abort at HEADERS_RECEIVED when possible, or at the first progress
        // event over budget if the server omitted Content-Length.
        function checkSize(event) {
            if (done) return false;
            if (ranged && Number(event.status) === 200) {
                cancel(new Error('服务器没有返回指定的字节范围'));
                return false;
            }
            if (limit != null) {
                const raw = event.responseHeaders || '';
                const length = /^content-length:[ \t]*(\d+)/im.exec(raw);
                const part = /^content-range:[ \t]*bytes[ \t]+(\d+)-(\d+)\//im.exec(raw);
                if (event.loaded > limit || event.total > limit ||
                    (length && Number(length[1]) > limit) ||
                    (part && Number(part[2]) - Number(part[1]) + 1 > limit)) {
                    cancel(new RangeError('下载内容超过当前内存上限'));
                    return false;
                }
            }
            return true;
        }
        request = GM_xmlhttpRequest({
            method: options.method || 'GET', url: String(url),
            headers: Object.fromEntries(headers.entries()),
            data: options.body, responseType: 'arraybuffer', anonymous: options.credentials === 'omit',
            timeout: 30000,
            ...(ranged || limit != null ? {onreadystatechange: checkSize, onprogress: checkSize} : {}),
            onload(response) {
                if (!checkSize(response)) return;
                try {
                    const body = response.response;
                    if (limit != null && body?.byteLength > limit) {
                        cancel(new RangeError('下载内容超过当前内存上限'));
                        return;
                    }
                    const result = new Response(body?.byteLength ? body : null, {
                        status: response.status || 502, headers: gmMediaHeaders(response.responseHeaders)
                    });
                    Object.defineProperty(result, 'url', {value: response.finalUrl || String(url)});
                    finish(null, result);
                } catch (error) { finish(error); }
            },
            onerror() { finish(new TypeError('网络请求失败')); },
            ontimeout() { finish(new TypeError('网络请求超时')); },
            onabort() { finish(new DOMException('Aborted', 'AbortError')); }
        });
        if (cancelled) request?.abort();
        if (!done && signal) {
            if (signal.aborted) abort();
            else signal.addEventListener('abort', abort, {once: true});
        }
    });
}

function createGmLoaderClass() {
    return class GmLoader {
        constructor() {
            this.stats = {aborted: false, loaded: 0, total: 0, retry: 0, chunkCount: 0,
                loading: {start: 0, first: 0, end: 0}, parsing: {start: 0, end: 0}, buffering: {start: 0, end: 0}};
        }
        load(context, config, callbacks) {
            this.context = context;
            this.callbacks = callbacks;
            this.controller = new AbortController();
            this.stats.loading.start = performance.now();
            const headers = {};
            if (context.rangeEnd > context.rangeStart) { headers.Range = 'bytes=' + context.rangeStart + '-' + (context.rangeEnd - 1); }
            gmFetch(context.url, {headers, signal: this.controller.signal, credentials: 'omit'})
                .then(async response => {
                    if (!response.ok) { throw {code: response.status, text: 'HTTP ' + response.status}; }
                    const data = context.responseType === 'arraybuffer' ? await response.arrayBuffer() : await response.text();
                    if (this.stats.aborted || !this.callbacks) { return; }
                    this.stats.loading.first = this.stats.loading.end = performance.now();
                    this.stats.loaded = this.stats.total = data.byteLength || data.length;
                    callbacks.onSuccess({url: response.url, data, code: response.status}, this.stats, context, null);
                }).catch(error => {
                    if (!this.stats.aborted && this.callbacks) {
                        callbacks.onError({code: error.code || 0, text: error.text || error.message}, context, null, this.stats);
                    }
                });
        }
        abort() {
            this.stats.aborted = true;
            if (this.controller) { this.controller.abort(); }
            if (this.callbacks && this.callbacks.onAbort) { this.callbacks.onAbort(this.stats, this.context, null); }
        }
        destroy() { this.abort(); this.callbacks = null; }
        getCacheAge() { return null; }
        getResponseHeader() { return null; }
    };
}

function storageArea(kind) {
    return {
        async get(defaults) {
            const values = kind === 'sync' ? readSettings() : getStored('queue.' + playerId, {});
            return defaults === null ? values : Object.assign({}, defaults, values);
        },
        async set(values) {
            const key = 'embyMultiWindow.panes.' + playerId;
            if (kind === 'session' && mode === 'player' && Array.isArray(values[key])) {
                panes = values[key];
                announcePlayer();
                return;
            }
            if (kind !== 'sync') { throw new Error('会话队列只由窗口通信层写入'); }
            setStored('settings', Object.assign({}, readSettings(), values));
        },
        async remove(keys) {
            const names = Array.isArray(keys) ? keys : [keys];
            if (kind === 'sync') {
                const settings = Object.assign({}, readSettings());
                for (const key of names) { delete settings[key]; }
                setStored('settings', settings);
                return;
            }
            for (const key of names) {
                // Every queued request is a distinct GM key, avoiding read/modify/write races.
                GM_deleteValue(namespace + 'request.' + key);
            }
        }
    };
}
const chrome = {
    windows: {getCurrent: async () => ({id: playerId})},
    storage: {sync: storageArea('sync'), session: storageArea('session'),
        onChanged: {addListener: callback => listeners.push(callback)}},
    runtime: {
        getManifest: () => ({version: VERSION}),
        getURL(name) {
            if (name !== 'hls.worker.js') { throw new Error('未知内置资源'); }
            if (!workerUrl) { workerUrl = URL.createObjectURL(new Blob([WORKER_SOURCE], {type: 'text/javascript'})); }
            return workerUrl;
        },
        onMessage: {addListener: callback => runtimeListeners.push(callback)},
        async sendMessage(message) {
            if (message.type === 'EMBY_MULTIWINDOW_NEW_PLAYER') {
                return {ok: true, windowId: prepareWindow(true)};
            }
            if (message.type === 'EMBY_MULTIWINDOW_JOIN_RESULT' && mode === 'player') {
                const requestId = message.requestId;
                const request = GM_getValue(requestKey(requestId));
                // Only the assigned player may acknowledge a still-queued handoff.
                if (request?.targetWindowId !== playerId || request.payload?.confirmJoin !== true) return;
                const ok = message.ok === true;
                const reason = typeof message.error === 'string' ? message.error : '';
                const error = ok ? '' : reason && !/https?:\/\/|api[_-]?key|token|bearer\s/i.test(reason)
                    ? reason : '多画面窗口未能加入影片。';
                setStored('joinResult', {requestId, ok, error});
                return;
            }
            throw new Error('未知窗口消息');
        }
    }
};

// Queue snapshots are synthesized from independent keys for safe concurrent adds.
chrome.storage.session.get = async () => {
    const queue = {};
    for (const key of GM_listValues()) {
        if (!key.startsWith(namespace + 'request.')) { continue; }
        const envelope = GM_getValue(key);
        const maxAge = envelope?.payload?.confirmJoin === true ? joinTimeoutMs : 120000;
        if (!envelope || Date.now() - envelope.created > maxAge) {
            const stopUrl = envelope && envelope.payload && envelope.payload.endpoints && envelope.payload.endpoints.stopEncoding;
            if (stopUrl) { gmFetch(stopUrl, {method: 'POST'}).catch(() => {}); }
            GM_deleteValue(key); continue;
        }
        if (envelope.targetWindowId === playerId) { queue[key.slice((namespace + 'request.').length)] = envelope; }
    }
    return queue;
};
GM_addValueChangeListener(namespace + 'settings', (_, oldValue = {}, newValue = {}) => {
    const changes = {};
    for (const key of new Set([...Object.keys(oldValue), ...Object.keys(newValue)])) {
        if (JSON.stringify(oldValue[key]) !== JSON.stringify(newValue[key])) {
            changes[key] = {oldValue: oldValue[key], newValue: newValue[key]};
        }
    }
    listeners.forEach(callback => callback(changes, 'sync'));
    if (changes.allowedSites) { activateEntry(); }
});

function reportJoin(requestId, ok, error) {
    window.postMessage({source: 'emby-multiwindow-extension', type: 'ADD_VIDEO_RESULT',
        requestId, ok, error}, location.origin);
}

function finishJoin(requestId, ok, error) {
    if (!pendingJoins.has(requestId)) return;
    clearTimeout(pendingJoins.get(requestId));
    pendingJoins.delete(requestId);
    GM_deleteValue(requestKey(requestId));
    if (getStored('joinResult', null)?.requestId === requestId) GM_deleteValue(namespace + 'joinResult');
    reportJoin(requestId, ok, error);
}

// One listener per page, regardless of the number of transfers. An enqueue is
// enough for detail-page requests, but the original player must wait for addPayload.
GM_addValueChangeListener(namespace + 'joinResult', (_, oldValue, result) => {
    if (result) finishJoin(result.requestId, result.ok === true, result.error);
});

function queuePayload(payload) {
    const id = payload.targetPlayerId || prepareWindow(!!payload.openInNewWindow, 'player', payload.item?.Id);
    // PlaybackInfo may finish after the reserved window was closed. Returning
    // success here would incorrectly pause the original Emby video.
    if (!playerAvailable(id)) { throw new Error('多画面窗口已关闭或连接超时，请重新添加。'); }
    payload.extraWindow = !!getStored('window.' + id, null)?.extraWindow;
    const requestId = payload.requestId;
    if (payload.confirmJoin === true) {
        if (pendingJoins.has(requestId)) return;
        pendingJoins.set(requestId, setTimeout(() => {
            finishJoin(requestId, false, '等待多画面窗口确认超时，请重试。');
        }, joinTimeoutMs));
    }
    GM_setValue(requestKey(requestId), {targetWindowId: id, payload, created: Date.now()});
    GM_setValue(namespace + 'queueSignal', {id, nonce: newId()});
}
GM_addValueChangeListener(namespace + 'queueSignal', (_, oldValue, signal) => {
    if (signal && signal.id === playerId) {
        runtimeListeners.forEach(callback => callback({type: 'EMBY_MULTIWINDOW_QUEUE_UPDATED', targetWindowId: playerId}));
    }
});

function announcePlayer() {
    for (const key of GM_listValues()) {
        if (key.startsWith(namespace + 'window.')) {
            const entry = GM_getValue(key);
            if (!entry || Date.now() - entry.seen > 60000) { GM_deleteValue(key); }
        }
    }
    setStored('window.' + playerId, {seen: Date.now(), origin: location.origin, panes, extraWindow});
}
GM_addValueChangeListener(namespace + 'focusSignal', (_, oldValue, signal) => {
    if (mode === 'player' && signal && signal.id === playerId) { window.focus(); }
});

function showSettings() { prepareWindow(true, 'options'); }
GM_registerMenuCommand('Emby 多画面：设置', showSettings);
GM_registerMenuCommand('启用此 Emby 网站', () => {
    const settings = readSettings();
    setStored('settings', Object.assign({}, settings, {allowedSites: [...new Set([...(settings.allowedSites || []), location.origin])]}));
    location.reload();
});

function mountPage(html, css) {
    const parsed = new DOMParser().parseFromString(html.replace(/<script\b[\s\S]*?<\/script>/gi, '')
        .replace(/<link\b[^>]*>/gi, ''), 'text/html');
    const element = document.importNode(parsed.documentElement, true);
    if (document.documentElement) { document.documentElement.replaceWith(element); }
    else { document.appendChild(element); }
    GM_addStyle(css);
}

function whenDocumentReady(callback) {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', callback, {once: true});
    } else { callback(); }
}

if (mode === 'player' || mode === 'options') {
    // Prevent the host application's deferred/module bootstrap from sharing the player DOM.
    const blocker = new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(node => {
        if (node.nodeType !== 1) { return; }
        if (node.tagName === 'SCRIPT') { node.remove(); }
        else { node.querySelectorAll('script').forEach(script => script.remove()); }
    })));
    blocker.observe(document, {childList: true, subtree: true});
    whenDocumentReady(() => blocker.disconnect());
}

if (mode === 'player') { whenDocumentReady(() => {
    mountPage(PLAYER_HTML, PLAYER_CSS);
    // mountPage replaces documentElement; initialize against the final player
    // document so the independent video controllers observe its tile lifetime.
    runPortraitFit();
    if (window.EmbyPortraitFit) { window.EmbyPortraitFit.attach(document); }
    announcePlayer();
    const heartbeat = setInterval(() => {
        announcePlayer();
        runtimeListeners.forEach(callback => callback({type: 'EMBY_MULTIWINDOW_QUEUE_UPDATED', targetWindowId: playerId}));
    }, 3000);
    window.addEventListener('focus', () => { setStored('activePlayer', playerId); announcePlayer(); });
    window.addEventListener('resize', () => {
        setStored('settings', Object.assign({}, readSettings(), {windowWidth: window.outerWidth, windowHeight: window.outerHeight}));
    });
    window.addEventListener('pagehide', () => {
        clearInterval(heartbeat);
        GM_deleteValue(namespace + 'window.' + playerId);
        if (workerUrl) { URL.revokeObjectURL(workerUrl); }
    });
    Hls.DefaultConfig.loader = createGmLoaderClass();
    runPlayer();
}); } else if (mode === 'options') { whenDocumentReady(() => {
    mountPage(OPTIONS_HTML, OPTIONS_CSS);
    runOptions();
}); } else { activateEntry(); }

function activateEntry() {
    if (mode === 'player' || mode === 'options' || !siteAllowed(location.href) || entryActivated) { return; }
    // A direct link explicitly selects the server player. A second installed
    // userscript must not process the first script's ADD_VIDEO messages again.
    if (/\/MultiWindow\/index\.html$/i.test(location.pathname) ||
        typeof window.__embyMultiWindowPrepareWindow === 'function') { return; }
    entryActivated = true;
    window.__embyMultiWindowPrepareWindow = (newWindow, itemId) => prepareWindow(newWindow, 'player', itemId);
    // The server entry checks the hook at startup and listens for late activation.
    window.dispatchEvent(new window.Event('emby-multiwindow-userscript-ready'));
    window.addEventListener('message', event => {
        const data = event.data;
        if (event.source !== window || event.origin !== location.origin || !data ||
            data.source !== 'emby-multiwindow-page' || data.type !== 'ADD_VIDEO' || !data.payload) { return; }
        try {
            queuePayload(data.payload);
            if (data.payload.confirmJoin !== true) reportJoin(data.payload.requestId, true);
        } catch (error) {
            const requestId = data.payload.requestId;
            if (pendingJoins.has(requestId)) finishJoin(requestId, false, error.message);
            else reportJoin(requestId, false, error.message);
        }
    });
    GM_addStyle(ENTRY_CSS);
    runEntry();
}

})();
