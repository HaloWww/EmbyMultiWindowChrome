# Emby 多画面播放器 1.4.0

这是 Emby Server 插件。DLL 内含登录页、选片页、播放器、原片缓存模块、HLS.js 和 Worker。
每个用户直接用自己的 Emby 账号访问当前服务器，沿用该账号的媒体访问和转码权限。
在 Emby 4.9.5.0 上开发和测试。

## Linux 原生安装

解压发布包，进入解压目录。安装会短暂停止并重启 Emby，请选择方便的时间。

```sh
sudo bash install-linux.sh
```

需要 systemd、curl 和 Python 3。安装器默认检查 `emby-server` 服务、`/var/lib/emby/plugins` 目录和本机 8096 端口。
它安装 `Emby.Plugins.MultiWindow.dll`，在 `/opt/emby-server/system/dashboard-ui/index.html` 的
`</body>` 前加入带有 EmbyMultiWindow 标记的资源引用，保留 Segment Loop 等原有页面内容。
修改前在数据目录的 `.multiwindow-install.*` 中备份需要更新的文件，检查失败会尝试还原并重启。
Emby 升级可能覆盖网页入口，届时可重复运行安装命令。安装同一版本且网页正常时无需重启。
可通过环境变量指定目录和服务器地址。

```sh
sudo EMBY_DATA_DIR=/var/lib/emby EMBY_WEB_DIR=/opt/emby-server/system/dashboard-ui EMBY_LOCAL_URL=http://127.0.0.1:8096 bash install-linux.sh
```

`sudo bash install-linux.sh --no-web` 仅安装 DLL，保留网页现状。也可手动停服，把 DLL 放进 Emby 数据目录下的 `plugins` 后再启动。仅安装 DLL 时提供独立播放器和菜单。
如要移除播放页和详情页入口，先执行 `sudo bash install-linux.sh --remove-web`。彻底卸载还需停服、移出该 DLL 并重启。

## 打开与使用

在浏览器中刷新 Emby Web，允许当前网站打开弹窗。

- **详情页** 点「加入更多画面」，使用 Emby 保存的续播进度。
- **播放中** 点右下角「加入多画面」，传入当前播放时间。网页版收到影片后暂停原播放器，重复添加、窗口已满或发送失败时保留原播放。
- **窗口** 普通点击复用当前分屏窗口，按住 Shift 点击新建。每组最多四路，部分手机会用新标签页显示。系统视频全屏无法显示网页按钮，先退出全屏再添加。
- **油猴优先** 油猴在当前站点已生效时，插件让出详情页和播放页入口，菜单主按钮也使用油猴。如果油猴被停用，刷新页面后恢复插件入口。
- **登录** 从同源 Emby Web 按钮进入时，分屏窗口在内存中使用当前账号会话。设置里的「断开连接」只清空分屏窗口，不会退出原 Emby。首次独立打开下面的直链时需要登录。

### 画面缩放

每路画面都可独立调整。轻触视频唤出控件，点击放大镜，选择「适应画面」或「铺满画面」，再拖动倍率滑杆调整到 100% 至 500%。只有超出画面边界的方向才可以平移。点「重置画面」恢复完整画面和 100% 倍率。

- 轻点视频显示或隐藏控件。两指在同一路画面上张开可放大，捏合可缩小，无需先打开面板。抬起任意一根手指，剩下的一根可以继续拖动画面。
- 放大后可以随时单指平移。要快进或快退，从进度条开始拖动。要调整顺序，从左上角点阵手柄开始拖动。
- 电脑上滚动鼠标滚轮可围绕指针缩放，按住中键拖动可平移。也可以选择「拖动选择画面」后用左键拖动。
- 网页版每个新画面默认显示完整视频，已有画面在横竖屏切换时保留缩放。调整仅改变本地显示，不修改媒体文件、播放进度或片段缓存。

### 独立网页

1. 点击「打开多画面播放器」，或在浏览器直接访问服务器地址后加 `/emby/MultiWindow/index.html`。使用反向代理时保留原有路径前缀。
2. 输入当前 Emby 服务器上的用户名和密码。默认仅在当前标签页保存登录会话。勾选「在此设备保持登录」后可在同一浏览器复用登录。页面不保存密码。设置中的「退出登录」会清除会话并通知服务器。
3. 选择媒体库，按片名搜索，或查看收藏和继续观看。点击封面选择最多四部影片。点底部的已选缩略图可取消选择。点击「开始播放」进入分屏。
4. 轻触视频显示控件。每路都可播放、暂停、拖动进度、开关声音。拖动左上角手柄可调整顺序。点右上角「＋」换片，点单路「×」关闭。设置里还可打开另一组画面。
5. 已有 Segment Loop 插件的服务器可直接选择保存的片段循环。支持 Highlights 接口的版本还会在封面上显示「↻ 片段」。没有该插件仍可播放完整视频。

网页默认静音内联播放。若系统限制自动播放，轻触画面开始播放。部分手机只允许用系统音量键调节音量，或不支持整个网页全屏。高分辨率多路播放受设备同时解码能力、网络、内存和服务器负载影响。

网页只播放同一台 Emby 上的点播视频。入口用于浏览器访问的 Emby Web，不修改 iOS 或 Android 官方 App。远程访问请通过 HTTPS 打开。播放器和服务器媒体接口应使用同一来源。

### 循环片段缓存

网页版默认在线循环。在选片页打开「播放设置」，为「每路片段缓存」选择 64 MB 至 4 GB 的容量，再选择循环片段。
手机可从 64 MB 试起。上限按画面分别计算，关闭画面后释放该路缓存。若容量不足，可缩短片段或按设备可用内存提高上限。

1. **优先缓存原片。** 适用于浏览器能直接播放的普通非分片 MP4、M4V 和 MOV。文件需包含一条视频轨，可以有一条 AAC 音轨，也可以没有音轨。
   播放器找到不晚于片段起点的最近一个关键帧，从该帧开始通过 HTTP Range 读取所需的压缩样本，在浏览器中重封装为 MP4。
   原片模式不会重新编码，保留原画质。需要浏览器支持 Blob 地址，服务器及反向代理支持字节范围请求。
   片段显示「✓ 原片内存」时，循环直接读取本机缓存。超过单画面缓存上限时会保持原画质在线循环。
2. **必要时尝试 HLS 缓存。** 若文件、音轨或字节范围请求不兼容，或原片片段无法播放，播放器会尝试使用可用的 HLS 流。
   这需要浏览器支持 Media Source，服务器转码时还需要相应的账号权限。HLS 沿用 Emby 协商的画质，转码可能影响实际效果。
3. **在线循环。** 若两种缓存均不可用，仍可在线循环。关闭缓存也可直接使用此方式。

缓存期间继续在线播放，缓存就绪后已暂停的画面保持暂停。「缓存 2.0×」表示平均每秒缓存约 2 秒视频。
实际耗时取决于原片码率、关键帧间隔、网络、设备性能和服务器负载。

## 从源码构建

在仓库根目录使用 PowerShell，指定 .NET 8 SDK 和 Emby 的 system 目录。编译需要该目录内的 MediaBrowser.Common、MediaBrowser.Model 和 MediaBrowser.Controller 程序集。

```powershell
./server/build.ps1 -EmbySystemPath 'C:\Emby\system'
```

可选参数 `-DotNet` 用于指定 dotnet 可执行文件。发布包写入 `dist`，只分发本插件和网页资源，不打包 Emby 的程序集。HLS.js 许可见发布包中的 HLS-LICENSE.txt。

## 联调测试

使用 Playwright 和 Chrome 运行 `node server/test-priority.cjs` 可离线验证油猴优先、窗口复用与回退。默认读取本项目的 Greasy Fork 脚本，可通过 `MW_TEST_USERSCRIPT` 指定其他版本。

`test-web.cjs` 面向独立测试服务器，默认使用本机 18097 端口。测试会播放视频、写入观看进度并退出测试账号。运行前准备 Playwright、Chromium 和 WebKit，在临时 Emby 中准备用户 `studio`，创建包含 Studio 01 到 Studio 06 的横版 MP4 测试库。在 Segment Loop 中为 Studio 01 保存 ID 为 `s1`、从 2500 到 5100 毫秒的片段。用 `MW_TEST_PASSWORD_FILE` 指定仅含测试密码的本地文件。

```sh
node server/test-web.cjs chromium
node server/test-web.cjs webkit
```

可通过 `MW_TEST_URL` 指定以 `/emby/MultiWindow/` 结尾的测试地址。设置 `MW_SCREENSHOTS` 可将截图保存到指定目录。已在 Windows 的 Emby 4.9.5.0 上用手机视口测试，实际 iPhone、iPad 和 Android 设备仍需验证。

`test-entry.cjs` 在本地 18097 端口的 MultiWindow QA 服务器测试详情页和播放页。将 `MW_TEST_INDEX` 指向已添加入口的测试用 Emby Web index.html，测试库中 Studio 03 和 04 的 ID 分别为 7 和 8，另需 ID 为 6、9、10 的影片。运行 `node server/test-entry.cjs chromium`、`node server/test-entry.cjs touch` 和 `node server/test-entry.cjs webkit`。
