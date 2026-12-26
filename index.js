(() => {
  "use strict";

  const {
    Plugin,
    Menu,
    showMessage,
    confirm,
    openTab,
    fetchSyncPost,
    getActiveEditor,
  } = require("siyuan");

  /* ============================================================
   * Lightgarden —— 把思源笔记文档发布到博客园
   *
   * 接口与博客园官方客户端 vscode-cnb 保持同一套(github.com/cnblogs/vscode-cnb):
   *   认证   PAT(个人访问令牌),在 account.cnblogs.com/settings/tokens 创建。
   *          请求头 Authorization: Bearer <PAT> + Authorization-Type: pat,
   *          不走 OAuth 浏览器授权(那需要回调地址,思源插件里没有)。
   *   用户   GET  https://api.cnblogs.com/api/users/v2   → 账号与博客地址
   *   管理   https://write.cnblogs.com/api
   *          POST   /posts                              创建(id=-1)/更新博文
   *          GET    /posts/{id}                         博文详情
   *          GET    /v2/blog-category-types/1/categories 随笔分类
   *          POST   /posts/body/images                  图片上传(multipart,返回 URL)
   *
   * 思源侧:
   *   /api/export/exportMdContent  文档 → Markdown(关掉 YAML 头与自动加标题)
   *   /api/file/getFile            读取工作空间内的本地图片字节
   *   /api/query/sql               搜文档 / 查标题
   *   /api/attr/getBlockAttrs      读文档 #标签# 预填博客园标签
   * 桌面端本地模式 webSecurity=false(思源 main.js),外部请求直接 fetch 即可。
   * 图标全部使用思源内置图标集(appearance/icons,litheness sprite):
   * <use xlink:href="#iconXxx"> 直接引用;品牌处保留自定义的芽图标。
   *
   * —— Hexo 静态博客(2026-10-16 新增) ——
   * 思源桌面端主窗口是 nodeIntegration: true(见 <安装目录>/resources/app/electron/main.js
   * 里 new BrowserWindow 的 webPreferences),所以插件前端里能直接
   * require("fs") / require("child_process")。于是「导出 Markdown → 写进博客仓库的
   * source/_posts → 在博客根目录执行 deploy.bat」整条链路都能在插件内跑完,
   * 不需要常驻辅助进程,也不需要用户手点脚本。
   *   导出   /api/export/exportMdContent(与博客园同一套,共用 exportDocMarkdown)
   *   图片   repo 模式直接 fs 复制进 <博客根目录>/<图片目录>;
   *          cnblogs 模式复用已有的图床上传(uploadDocImages)
   *   落盘   fs.mkdirSync + fs.writeFileSync(UTF-8 无 BOM)
   *   部署   child_process.spawn("cmd.exe", ["/c", 部署命令], { cwd: 博客根目录 })
   *          输出用 UTF-8 解(命令前先 chcp 65001),再逐行写进发布日志
   * 移动端 / 浏览器端(通过浏览器访问内核)没有这两个模块,能力探测失败时
   * 明确提示「请在思源桌面端使用」,不影响博客园那条通道。
   * ============================================================ */

  /* 显示用的名字(提示语前缀)。内部品牌/类名前缀仍用 Lightgarden,别混 */
  const NAME = "轻舟";
  const DATA_KEY = "settings";
  /* 发布关系日志:比 settings 多一层保护,mappings / publishQueue 不能只靠这一份文件 */
  const JOURNAL_KEY = "publishJournal";
  /* 标签页类型:addTab 注册用;openTab 时以 name + 该值作为 custom.id */
  const TAB_TYPE = "LightgardenTab";

  /* 品牌图标:自定义的一株小芽(其余图标全部走思源内置集) */
  const ICON_ID = "iconLightgarden";
  /* 顶栏标签页图标:轻舟(帆船)。
     规格照抄思源自己的图标(appearance/icons/litheness/icon.js):那里 230 个 symbol
     清一色是 viewBox="0 0 24 24" + stroke-width="1.7" + fill:none + currentColor,
     线条占比 1.7/24 ≈ 7.08%。我们这份用 32 格画布,等比例换算过来就是 **2.27** ——
     之前写 2(占比 6.25%)比原生细一成多,摆在旁边显"飘",这才是看着不统一的原因。
     图形撑满 x 2~30(28 格),帆宽 11.8、船身厚 9.4 */
  const ICON_SVG =
    `<symbol id="${ICON_ID}" viewBox="0 0 32 32" fill="none" stroke="currentColor"` +
    ` stroke-width="2.27" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="M13.8 1.2V19"/>` +
    `<path d="M17.2 3.6V18.4h11.8z"/>` +
    `<path d="M2 18.6q14 6 28 0l-4.6 9.6q-9.8 3.4-19.6 0z"/>` +
    `</symbol>`;

  /* 默认头像:内联 SVG 渐变方块(与 LiteDo 轻办 同款),未连接或无头像时显示。
     走 data URI,不引用任何外部资源,离线也不会裂图 */
  const DEFAULT_AVATAR =
    "data:image/svg+xml;charset=utf-8," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80">' +
      '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0%" stop-color="#667eea"/><stop offset="100%" stop-color="#764ba2"/>' +
      '</linearGradient></defs>' +
      '<rect width="80" height="80" rx="12" fill="url(#g)"/>' +
      '<circle cx="40" cy="31" r="14" fill="#fff" opacity="0.95"/>' +
      '<path d="M15 72 C15 58 27 50 40 50 C53 50 65 58 65 72 Z" fill="#fff" opacity="0.95"/>' +
      '</svg>'
    );

  /* —— 博客园接口地址(与 vscode-cnb 的 ApiBase 一致) —— */
  const API_OPEN = "https://api.cnblogs.com/api";
  const API_WRITE = "https://write.cnblogs.com/api";
  const PAT_HELP_URL = "https://account.cnblogs.com/settings/tokens";
  const META_SETTINGS_URL = "https://i.cnblogs.com/settings";
  const META_ENDPOINT_HINT = "https://rpc.cnblogs.com/metaweblog/你的博客地址";

  /* Post.postType:1 = 随笔(博客园里最常见的博文类型) */
  const POST_TYPE_BLOG = 1;

  /* 发布视图两张表(发布清单 / 本地关联)的每页条数:设置页「列表显示」里可改。
     行高约 60px,默认 10 条差不多正好一屏;再多就靠翻页,而不是靠把页面拖长。
     上下限用于兜住手输的 0 / 9999,免得表格被拉成一列或几千像素高 */
  const LIST_PAGE_SIZE_DEFAULT = 10;
  const LIST_PAGE_SIZE_MIN = 5;
  const LIST_PAGE_SIZE_MAX = 100;

  /* 把存下来的值规范成合法的每页条数:空 / 非数字回落默认值,越界收口到边界。
     只管「读历史数据」;设置页输入框的实时校验在 _renderSettingsView 里单独做 */
  function normListPageSize(v) {
    if (v == null || v === "") return LIST_PAGE_SIZE_DEFAULT;
    const n = Math.floor(Number(v));
    if (!Number.isFinite(n)) return LIST_PAGE_SIZE_DEFAULT;
    return Math.min(Math.max(n, LIST_PAGE_SIZE_MIN), LIST_PAGE_SIZE_MAX);
  }

  /* ============================================================
   * Hexo 静态博客:默认配置与取值收口
   *
   * 数据以扁平键存在同一个 settings 文件里(与博客园那套并列):
   *   hexoRoot        博客根目录(含 _config.yml 与 deploy.bat 的那一层)
   *   hexoSubdir      文章目录(相对博客根目录,默认 source/_posts)
   *   hexoAssets      图片落盘目录(相对博客根目录)
   *   hexoAssetUrl    正文里图片引用的 URL 前缀
   *   hexoAuthor      写进 front-matter 的 author(文档属性里没写 author 时才会用到;
   *                   date / tags / categories / cover / abbrlink 这些都只认文档属性)
   *   hexoDeployCmd   部署命令,在博客根目录下执行
   *   hexoAutoDeploy  写完文章是否立刻执行部署
   *   hexoKeepFolder  是否按文档所在文件夹在文章目录下再建子目录
   *   hexoImageMode   本地图片怎么处理:repo / cnblogs / keep
   *   hexoMappings    docId → { file, dir, fileName, title, cats, tags, date, updatedAt }
   *                  dir / fileName 是发布时用户确认的「保存位置 / 文件名」,
   *                  重新发布时照它回填,不再跟着文档树重新推一遍
   * ============================================================ */

  const HEXO_DEFAULTS = {
    hexoRoot: "",
    hexoSubdir: "source/_posts",
    hexoAssets: "source/images/qy",
    hexoAssetUrl: "",
    hexoAuthor: "",
    hexoDeployCmd: "deploy.bat",
    hexoAutoDeploy: true,
    hexoKeepFolder: true,
    /* 图片默认走 PicGo 上传到图床(和 Typora 那套一样):
       本地 assets 图 → 图床 URL,文档里的链接不动,只改发布出去的那份 */
    hexoImageMode: "picgo",
    /* 思源里的字体颜色 / 背景色导出成 var(--b3-font-colorN) 这种主题变量,
       博客没有那套变量就会把它们当废值丢掉。默认换成类名,颜色交给博客 CSS
       (亮 / 深两套、半截高亮都只有走 CSS 才能做);想免适配就切「烘焙成颜色」 */
    hexoStyleMode: "class",
    hexoPicgoServer: "http://127.0.0.1:36677",
    hexoPicgoPath: "",
    /* 设置里的「常驻属性」总开关:关掉后既写不进 front-matter,
       发布弹窗的「笔记属性」里也不再显示那一截 */
    hexoFixedAttrsOn: true,
  };

  /* 本地图片的处理方式(设置页分段控件 + 发布弹窗里的说明共用一份文案) */
  const HEXO_IMG_MODES = [
    { value: "picgo", label: "上传到图床(PicGo)" },
    { value: "repo", label: "复制到博客仓库" },
    { value: "cnblogs", label: "上传到博客园图床" },
    { value: "keep", label: "保持原样" },
  ];

  /* 思源行内文字颜色 / 背景色在博客里的落法 */
  const HEXO_STYLE_MODES = [
    { value: "hex", label: "烘焙成颜色" },
    { value: "class", label: "换成类名" },
    { value: "keep", label: "保持原样" },
  ];

  /* 自定义头像落在 <工作空间>/data/public/<插件名>/ 下 ——
     data/public 会被思源以 /public/ 暴露出来,而且它不是 assets(那是文档资源目录)。
     再按插件名分一层子目录:public 根下是公共位置,不该被各个插件各自塞东西 */
  const AVATAR_ROOT = "public";
  const AVATAR_PREFIX = "qy-avatar";

  /* PicGo 内建 HTTP 服务的默认端口(设置 → PicGo设置 → 设置 Server 里改) */
  const PICGO_SERVER_DEFAULT = "http://127.0.0.1:36677";
  /* 一张图都不许丢:单张上传的超时上限 */
  const PICGO_UPLOAD_TIMEOUT = 60000;

  /* 图片目录名与 URL 前缀的兜底值(用户清空输入框时用) */
  const HEXO_ASSETS_DIR = "source/images/qy";
  const HEXO_ASSET_URL = "/images/qy";

  /* 部署命令的超时上限:hexo g + hexo d 推 GitHub 慢的时候要好几分钟,
     给足 15 分钟;真卡死了也不会把插件永远锁在「部署中」 */
  const HEXO_DEPLOY_TIMEOUT = 15 * 60 * 1000;

  /* 设置页里「清空」类设置项的按钮 role(写死映射,免得键名带驼峰进 data-role) */
  const CLEAR_ROLE = {
    assetCache: "s-clear-cache",
    picgoCache: "s-clear-picgo",
    mappings: "s-clear-map",
    hexoMappings: "s-clear-hexo-map",
  };

  /* 设置页的左侧分类(数组顺序 = 菜单顺序)。
     key 会存进 _ui.settingPane 并出现在 data-cat 上,改动时三处一起改。
     每个分类 = 若干分组(带标题的卡片),分组里是设置项:
       type: toggle 开关 / num 数字输入 / status 只读状态 / clear 清空按钮 / account 账号卡片
     title 与 desc 是静态文案,搜索过滤拿它做匹配;带数字的部分在渲染时补(见 _setItemValue) */
  const SETTING_PANES = [
    {
      key: "look", icon: "iconImage", label: "外观",
      groups: [
        { title: "头像", items: [
          { key: "avatar", type: "avatar", title: "插件头像",
            desc: "显示在侧栏顶部。图片存在 <工作空间>/data/public/<插件名>/ 下,不放进资源目录;不设的话用博客园头像,再没有就是默认图。" },
        ] },
      ],
    },
    {
      key: "account", icon: "iconAccount", label: "博客园账号",
      groups: [
        { title: "登录状态", items: [
          { key: "account", type: "account", title: "博客园账号", desc: "头像、昵称与登录状态" },
          { key: "pat", type: "status", title: "MetaWeblog访问令牌",
            desc: "使用博客园 MetaWeblog 访问地址、用户名和访问令牌登录。令牌只保存在你的思源工作空间里,不会上传到任何第三方,以后无需重复创建。" },
        ] },
      ],
    },
    {
      key: "defaults", icon: "iconSettings", label: "发布默认值",
      groups: [
        { title: "发布默认值", items: [
          { key: "defaultDraft", type: "toggle", title: "新文档默认存为草稿", desc: "打开发布弹窗时,「发布」默认不勾选" },
          { key: "uploadImages", type: "toggle", title: "默认上传本地图片到博客园", desc: "发布时把文档里的本地图片传到博客园图床" },
          { key: "autoTags", type: "toggle", title: "默认合并文档 #标签# 到博文标签", desc: "文档里的 #标签# 会自动填进博文的标签" },
          { key: "openAfterPublish", type: "toggle", title: "发布成功后自动打开博文", desc: "用默认浏览器打开刚发布的那一篇" },
        ] },
      ],
    },
    {
      key: "hexo", icon: "iconFileText", label: "Hexo 博客",
      groups: [
        { title: "博客仓库", items: [
          { key: "hexoRoot", type: "text", wide: true, verify: true, placeholder: "E:\\Blog",
            title: "博客根目录",
            desc: "Hexo 站点所在的文件夹(里面有 _config.yml 与 deploy.bat 的那一层)。文章会写进它下面的「文章目录」,部署命令也在它下面执行。" },
          { key: "hexoSubdir", type: "text", placeholder: "source/_posts",
            title: "文章目录",
            desc: "相对博客根目录。文章就落在这个目录里,默认 source/_posts。" },
          { key: "hexoDeployCmd", type: "text", placeholder: "deploy.bat",
            title: "部署命令",
            desc: "在博客根目录下执行的命令,默认就是你平时双击的 deploy.bat;也可以填 hexo clean && hexo g && hexo d。" },
        ] },
        { title: "文章信息", items: [
          { key: "hexoAuthor", type: "text", placeholder: "捞月亮の小北",
            title: "作者",
            desc: "写进 front-matter 的 author。文档「笔记属性」里自己写了 author 就以文档为准;其余字段(date / tags / categories / cover / abbrlink…)全部来自文档属性,不在这里配。" },
        ] },
        { title: "常驻属性", items: [
          { key: "hexoFixedAttrsOn", type: "toggle",
            title: "启用常驻属性",
            desc: "常驻属性 = 每篇文章都会带上的 front-matter 字段(比如 top / mathjax / sticky)。关掉它,发布弹窗的「笔记属性」里不再显示这几行,也不会写进文章 —— 只是暂时收起,配置都还在。" },
          { key: "hexoFixedAttrs", type: "attrs", block: true,
            title: "属性列表",
            desc: "这里加的属性和发布弹窗里「添加属性」加的写法一样,区别是它对每一篇都生效,不用逐篇填。值可以留空 —— 留空时发布弹窗里那一行显示成「没有值」,等哪篇要用再就地填。文档里自己写了同名属性时以文档为准。" },
        ] },
        { title: "发布行为", items: [
          { key: "hexoImageMode", type: "select", options: HEXO_IMG_MODES,
            title: "本地图片处理",
            desc: "默认「上传到图床(PicGo)」:发布时把文档里的本地图交给 PicGo,换回图床地址写进博客(和你 Typora 里那套一样),思源文档里的图片链接不动。发布弹窗里上传封面图、以及它最终写进 cover 的地址,也按这条设置走。" },
          { key: "hexoStyleMode", type: "select", options: HEXO_STYLE_MODES,
            title: "文字颜色与底色",
            desc: "文档里的字体颜色、背景色导出成 Markdown 时是 var(--b3-font-colorN) 这种思源主题变量,博客上没有那套变量,浏览器会直接把颜色声明丢掉 —— 这就是「发了之后样式没了」的原因。「烘焙成颜色」把它们按思源当前主题算成具体色值写进文章,博客不用改就能看到(想让它稳,建议在平常写作用的那套主题下发);「换成类名」写成 class=\"sy-c-3 / sy-bg-4\",颜色交给你博客的 CSS 控制,适合自己做了样式适配的情况。" },
          { key: "hexoPicgoServer", type: "text", placeholder: PICGO_SERVER_DEFAULT,
            title: "PicGo 服务地址",
            desc: "PicGo 内建的 HTTP 服务,默认 http://127.0.0.1:36677;在 PicGo 的「PicGo设置 → 设置 Server」里确认它是开着的。点上面「博客根目录」那行的「检测」也会一并验它。" },
          { key: "hexoPicgoPath", type: "text", placeholder: "D:\\Software\\PicGo\\PicGo.exe",
            title: "PicGo 程序路径",
            desc: "服务连不上时的备用方案:直接调 PicGo.exe 上传(和 Typora 用的是同一条路)。留空就只用服务。" },
          { key: "hexoAutoDeploy", type: "toggle",
            title: "写入后自动部署",
            desc: "文章落盘后立刻在博客根目录执行上面的部署命令,省得再回去双击脚本。" },
          { key: "hexoKeepFolder", type: "toggle",
            title: "按文档所在文件夹建子目录",
            desc: "思源里的 /学习笔记/CSharp基础/xxx 会写成 文章目录/学习笔记/CSharp基础/xxx.md,和你现在的博客结构保持一致。" },
          { key: "hexoAssets", type: "text", placeholder: HEXO_ASSETS_DIR,
            title: "图片目录",
            desc: "仅在图片处理方式为「复制到博客仓库」时使用:图片落在这个目录,默认 source/images/qy。" },
          { key: "hexoAssetUrl", type: "text", placeholder: "留空自动推导",
            title: "图片引用前缀",
            desc: "正文里图片地址的前缀,留空时按图片目录自动推导(去掉开头的 source 再加 /)。" },
        ] },
        { title: "数据管理", items: [
          { key: "hexoMappings", type: "clear", unit: "条",
            title: "文档 ↔ 文章文件记录",
            desc: "记着「思源文档 → 博客仓库里的哪个 .md」,靠它在「本地关联」里展示,并在再发布时直接覆盖同一个文件。",
            warn: " 清空后:插件会忘记对应关系,再发布会当成一篇新文章(同名文件仍会被覆盖,不会产生重复文件)。" },
        ] },
      ],
    },
    {
      key: "lumina", icon: "iconTag", label: "说说设置",
      groups: [
        { title: "碎碎念数据", items: [
          { key: "luminaFile", type: "lumina", title: "lumina.yml",
            desc: "把博客 source/_data/lumina.yml 接进插件，之后「博客数据」那一页就能直接写碎碎念。" },
        ] },
      ],
    },
    {
      key: "display", icon: "iconLayoutGrid", label: "列表显示",
      groups: [
        { title: "列表显示", items: [
          { key: "listPageSize", type: "num", title: "每页展示条数",
            desc: `「发布清单」与「本地关联」每页显示多少条,可填 ${LIST_PAGE_SIZE_MIN}~${LIST_PAGE_SIZE_MAX},默认 ${LIST_PAGE_SIZE_DEFAULT} 条。条目超过一页时卡片下方会出现翻页条。` },
        ] },
      ],
    },
    {
      key: "data", icon: "iconDatabase", label: "数据管理",
      groups: [
        { title: "数据管理", items: [
          { key: "assetCache", type: "clear", unit: "张", size: true, title: "博客园图床缓存",
            desc: "记着「本地图片 → 博客园图床地址」的对应,靠它避免同一张图重复上传。只有缓存里的图片已在博客园被删、发布一直报错时才需要清。",
            warn: " 清空后:下次发布会把文档里的本地图片全部重传一遍,图床里因此多出重复图片。" },
          { key: "picgoCache", type: "clear", unit: "张", size: true, title: "PicGo 图床缓存",
            desc: "记着「本地图片 → PicGo 图床地址」的对应,发布到 Hexo 时同一张图不会重复上传。换了图床(比如从 SM.MS 换成阿里云 / GitHub)之后要清一次,不然新文章里贴的还是旧图床的地址。",
            warn: " 清空后:下次发布会把文档里的本地图片全部重传一遍,新图床里因此多出重复图片。" },
          { key: "mappings", type: "clear", unit: "条", title: "文档 ↔ 博文关联记录",
            desc: "记着「思源文档 → 博客园博文」的对应,靠它判断再发布是更新还是新建。只有想把同一篇文档再发成一篇独立博文时才需要清。",
            warn: " 清空后:插件会忘记对应关系,再发布会新建一篇,博客园里出现重复博文(原博文不会删)。" },
        ] },
      ],
    },
  ];

  /* ============================================================
   * 通用小工具
   * ============================================================ */

  /* HTML 转义:所有用户内容(文档标题、博文标题、URL)进 innerHTML 前都要过一遍 */
  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  /* 思源内置图标(litheness sprite):任何 symbol 都可直接 <use> 引用 */
  function lgIcon(id, cls) {
    return `<svg class="LightgardenIcon${cls ? ` ${cls}` : ""}"><use xlink:href="#${id}"></use></svg>`;
  }

  /* 外部链接:文本 + 小链形图标,替代箭头符号 */
  function lgLink(url, text) {
    return `<a class="LightgardenLink" target="_blank" href="${escHtml(fixUrl(url))}">${escHtml(text)}${lgIcon("iconLink")}</a>`;
  }

  /* 空态:图标 + 文案 */
  function lgEmpty(icon, text) {
    return `<div class="LightgardenEmpty">${lgIcon(icon, "LightgardenEmpty__icon")}<span>${escHtml(text)}</span></div>`;
  }

  /* 头像占位:中文取首字、英文取首字母(大写)。
     色相按昵称算一个固定值,同一个账号每次都是同一个颜色 ——
     拿不到头像时也不至于顶一块灰方块 */
  function avatarInitial(name) {
    const s = String(name || "").trim();
    if (!s) return "?";
    const ch = [...s][0];
    return /[a-z]/i.test(ch) ? ch.toUpperCase() : ch;
  }

  function avatarHue(name) {
    let h = 0;
    for (const ch of String(name || "?")) h = (h * 31 + ch.codePointAt(0)) % 360;
    return h;
  }

  /* 复制到剪贴板:优先 navigator.clipboard,失败回落 execCommand */
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        return ok;
      } catch (e2) {
        return false;
      }
    }
  }

  function fmtTime(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function fmtIso(iso) {
    if (!iso) return "";
    const s = String(iso).trim();
    /* 思源 blocks.updated 是紧凑格式 YYYYMMDDHHmmss(Date.parse 认不出来,
       会原样吐回去,列表里就显示成一串数字),先单独转一道;
       博客园返回的 ISO 字符串不受影响,仍走下面的 Date.parse。 */
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(s);
    if (m) return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
    const t = Date.parse(s);
    return Number.isNaN(t) ? s : fmtTime(t);
  }

  /* 博文链接可能是协议相对(//www.cnblogs.com/...),补全 https */
  function fixUrl(url) {
    if (!url) return "";
    return url.startsWith("//") ? `https:${url}` : url;
  }

  /* 字符串的 UTF-8 字节数。不用 Buffer / Blob —— 浏览器访问内核时也能跑,
     手动数一遍最稳(代理对算 4 字节,与 UTF-8 一致) */
  function utf8Bytes(s) {
    const str = String(s == null ? "" : s);
    let n = 0;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++; }
      else n += 3;
    }
    return n;
  }

  /* 字节数 → 人看的单位:512 B / 21.4 KB / 1.2 MB */
  function fmtBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }

  function errText(e) {
    return e && e.message ? String(e.message) : String(e || "未知错误");
  }

  /* ============================================================
   * 思源内核接口
   * ============================================================ */

  /* 内核 JSON 接口统一走 fetchSyncPost,返回 {code, msg, data} */
  async function kernelJson(url, data) {
    const res = await fetchSyncPost(url, data || {});
    if (!res || typeof res.code !== "number") {
      throw new Error(`${url}: 响应格式异常`);
    }
    if (res.code !== 0) {
      throw new Error(res.msg || `${url}: 内核返回 ${res.code}`);
    }
    return res.data;
  }

  /* 内核二进制接口(/api/file/getFile)返回原始字节,要自己 fetch。
     200 = 文件字节;202 / JSON = 没读到(加密、不存在等),统一按 null 处理 */
  async function kernelBytes(url, data) {
    try {
      const res = await window.fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data || {}),
      });
      if (res.status !== 200) return null;
      const ct = res.headers.get("content-type") || "";
      if (ct.includes("application/json")) return null;
      return await res.arrayBuffer();
    } catch (e) {
      console.warn(`${NAME}: 读取内核文件失败`, url, e);
      return null;
    }
  }

  /* 思源内核转发(/api/network/forwardProxy):鸿蒙 / 移动端 WebView 里没有
     Node 的 require("https") 与 Buffer,而博客园接口没有 CORS 头,浏览器
     fetch 会被直接拦下。交给思源内核代为发起请求并拿回 status / 文本。
     返回结构与 nodeRequest 对齐:{ status, text }。
     只用于纯文本请求体(JSON / XML),二进制走 MetaWeblog 的 base64 文本。 */
  async function kernelForward(method, url, headers, bodyText, timeout) {
    const h = Object.assign({}, headers || {});
    const contentType = h["Content-Type"] || h["content-type"] || "";
    const arg = {
      url: String(url),
      method: String(method || "GET").toUpperCase(),
      timeout: timeout || 30000,
      contentType: contentType,
      headers: h,
    };
    if (bodyText != null) arg.payload = String(bodyText);
    const res = await fetchSyncPost("/api/network/forwardProxy", arg);
    if (!res || res.code !== 0) {
      throw new Error((res && res.msg) || "思源内核转发请求失败");
    }
    const data = res.data || {};
    let text = data.body == null ? "" : String(data.body);
    /* 非文本响应内核会以 base64 回传,这里只按 UTF-8 还原文本 */
    if (data.bodyEncoding === "base64") {
      try {
        const bin = atob(text);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        text = new TextDecoder("utf-8").decode(bytes);
      } catch (e) { /* 保持原样 */ }
    }
    return { status: Number(data.status) || 0, text: text };
  }

  /* 文档 → Markdown。
     yfm=false 去掉 YAML 头、addTitle=false 不自动加一级标题 —— 博客园的
     标题单独填,正文里再放一个同名 H1 会重复。
     老版本内核不认识这两个参数,会忽略并按配置导出,所以这里再兜底清洗一次。 */
  async function exportDocMarkdown(docId) {
    const data = await kernelJson("/api/export/exportMdContent", {
      id: docId,
      yfm: false,
      addTitle: false,
    });
    if (!data || typeof data.content !== "string") {
      throw new Error("导出 Markdown 失败:内核响应缺少 content");
    }
    return { hPath: data.hPath || "", content: stripYfm(data.content) };
  }

  /* 兜底:去掉内核可能带上的 YAML 头(--- ... ---)与开头的同名一级标题 */
  function stripYfm(md) {
    let out = md;
    const m = out.match(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/);
    if (m) out = out.slice(m[0].length);
    return out.replace(/^\s+/, "");
  }

  /* ============================================================
   * Markdown → HTML(发博客园时用)
   *
   * 博客园 MetaWeblog 的 description 是按 HTML 存的:直接丢 Markdown 原文,
   * 换行会被 HTML 折叠,标题 / 表格 / 代码块全变成字面量,整篇糊成一大段。
   * 所以发送前先转成 HTML —— 优先用内核自己的 Lute(/api/lute/md2html),
   * 渲染结果和思源里看到的一致;内核没这个接口时退回下面的简版转换。
   * ============================================================ */

  async function mdToHtml(md) {
    const text = String(md || "");
    if (!text.trim()) return "";
    try {
      const data = await kernelJson("/api/lute/md2html", { markdown: text });
      if (data && typeof data.html === "string" && data.html.trim()) {
        /* Lute 会给每个块挂上思源的 id / updated 属性,博客园用不上,去掉更干净 */
        const html = data.html.replace(/\s+id="[^"]*"/g, "").replace(/\s+updated="[^"]*"/g, "");
        return cnblogsHtml(html);
      }
    } catch (e) {
      console.warn(`${NAME}:内核 md2html 不可用,改用内置转换`, e);
    }
    return cnblogsHtml(mdToHtmlSimple(text));
  }

  /* ============================================================
   * 博客园只认标准 HTML + 自己的 MathJax:
   *   - Lute 的数学块是 div/span.language-math,博客园会当成普通文字显示,
   *     要还原成 $...$ / $$...$$ 交给博客园的 MathJax;
   *   - callout 是思源自己的 div.callout,博客园没有这段 CSS,
   *     用原生 blockquote 保留图标、标题和内容;
   *   - 表格单元格里的内联 HTML(比如 <sub>)会被 Lute 转义成字面量,
   *     在单元格范围内还原常用的行内标签,并去掉单元格里多余的 <p>。
   * ============================================================ */
  function cnblogsHtml(html) {
    let out = String(html || "");

    /* 数学:先块级后行内;博客园后台开启 MathJax3 后认 $/$$ */
    out = out.replace(/<div\s+class="language-math"[^>]*>([\s\S]*?)<\/div>/g,
      (m, tex) => `<div>$$${tex.trim()}$$</div>`);
    out = out.replace(/<span\s+class="language-math"[^>]*>([\s\S]*?)<\/span>/g,
      (m, tex) => `$${tex.trim()}$`);

    /* 表格单元格:还原 Lute 转义的行内标签,顺手清理 <p> 与 &#10; */
    out = out.replace(/<(th|td)(\b[^>]*)>([\s\S]*?)<\/\1>/gi, (m, tag, attrs, body) => {
      let cell = body;
      cell = cell.replace(/&lt;(\/?)(sub|sup|br|mark|kbd|u|s|del|ins|b|i|em|strong)&gt;/gi,
        (m2, slash, name) => `<${slash}${name}>`);
      cell = cell.replace(/&lt;\/?p(?:\s[^&]*)?&gt;/gi, " ");
      cell = cell.replace(/&#10;|&#xA;/gi, " ");
      return `<${tag}${attrs}>${cell.trim()}</${tag}>`;
    });

    /* callout:按 div 嵌套深度找配对的结束标签,内容里的 div(如公式)不会被截断 */
    out = cnblogsCallouts(out);
    return out.replace(/<p>\u200d<\/p>/g, "");
  }

  function cnblogsDivClose(html, from) {
    let depth = 1;
    let i = from;
    while (i < html.length) {
      const nextOpen = html.indexOf("<div", i);
      const nextClose = html.indexOf("</div>", i);
      if (nextClose < 0) return html.length;
      if (nextOpen >= 0 && nextOpen < nextClose && /^<div[\s>]/i.test(html.slice(nextOpen, nextOpen + 5))) {
        depth++;
        const gt = html.indexOf(">", nextOpen);
        i = gt >= 0 ? gt + 1 : nextOpen + 4;
      } else if (nextOpen >= 0 && nextOpen < nextClose) {
        i = nextOpen + 4;
      } else {
        depth--;
        if (depth === 0) return nextClose;
        i = nextClose + 6;
      }
    }
    return html.length;
  }

  function cnblogsCallouts(html) {
    const out = [];
    const re = /<div\s+class="callout"[^>]*>/g;
    let pos = 0;
    let m;
    while ((m = re.exec(html))) {
      if (m.index < pos) continue;
      const tagEnd = m.index + m[0].length;
      const close = cnblogsDivClose(html, tagEnd);
      if (close >= html.length) break;
      const inner = html.slice(tagEnd, close);
      const infoMatch = inner.match(/<div\s+class="callout-info"[^>]*>([\s\S]*?)<\/div>/);
      const info = infoMatch ? infoMatch[1] : "";
      const iconMatch = info.match(/<span[^>]*class="callout-icon"[^>]*>([\s\S]*?)<\/span>/);
      const titleMatch = info.match(/<span[^>]*class="callout-title"[^>]*>([\s\S]*?)<\/span>/);
      const icon = iconMatch ? iconMatch[1].trim() : "";
      const title = titleMatch ? titleMatch[1].replace(/<[^>]*>/g, "").trim() : "";
      let content = "";
      const cm = /<div\s+class="callout-content"[^>]*>/.exec(inner);
      if (cm) {
        const cStart = cm.index + cm[0].length;
        const cEnd = cnblogsDivClose(inner, cStart);
        content = inner.slice(cStart, cEnd);
      }
      const head = [icon, title].filter(Boolean).join(" ");
      out.push(html.slice(pos, m.index));
      out.push(`<blockquote>${head ? `<p><strong>${head}</strong></p>` : ""}${cnblogsHtml(content)}</blockquote>`);
      pos = close + 6;
      re.lastIndex = pos;
    }
    out.push(html.slice(pos));
    return out.join("");
  }

  /* 简版 Markdown → HTML:只为「内核没有 md2html」这种老版本兜底,
     覆盖标题 / 列表 / 引用 / 代码块 / 表格 / 分隔线 / 常用行内标记,不做嵌套的花活 */
  function mdToHtmlSimple(md) {
    const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const inline = (s) => esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
      .replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, '<img alt="$1" src="$2">')
      .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, '<a href="$2">$1</a>')
      .replace(/~~([^~]+)~~/g, "<del>$1</del>");

    const lines = String(md || "").split(/\r?\n/);
    const out = [];
    let i = 0;
    const isTableSep = (s) => /^\s*\|?[\s:-]*-[\s|:-]*$/.test(s) && s.includes("-");

    while (i < lines.length) {
      const line = lines[i];

      /* 围栏代码块 */
      const fence = line.match(/^\s*```\s*([\w+#-]*)\s*$/);
      if (fence) {
        const lang = fence[1];
        const buf = [];
        i++;
        while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++]);
        i++; /* 跳过收尾的 ``` */
        out.push(`<pre><code${lang ? ` class="language-${esc(lang)}"` : ""}>${esc(buf.join("\n"))}</code></pre>`);
        continue;
      }

      if (!line.trim()) { i++; continue; }

      const h = line.match(/^(#{1,6})\s+(.*)$/);
      if (h) {
        const lv = h[1].length;
        out.push(`<h${lv}>${inline(h[2])}</h${lv}>`);
        i++;
        continue;
      }

      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { out.push("<hr>"); i++; continue; }

      /* 表格:当前行像表头,下一行是 |---|---| */
      if (line.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const cells = (s) => s.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").map((c) => c.trim());
        const head = cells(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(cells(lines[i++]));
        out.push("<table><thead><tr>" + head.map((c) => `<th>${inline(c)}</th>`).join("") + "</tr></thead><tbody>"
          + rows.map((r) => "<tr>" + r.map((c) => `<td>${inline(c)}</td>`).join("") + "</tr>").join("")
          + "</tbody></table>");
        continue;
      }

      /* 引用:连续的 > 行收成一块 */
      if (/^\s*>\s?/.test(line)) {
        const buf = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ""));
        out.push(`<blockquote><p>${inline(buf.join(" "))}</p></blockquote>`);
        continue;
      }

      /* 列表:连续同类标记收成一个列表,缩进 2 空格以上算一层嵌套 */
      const li = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
      if (li) {
        const ordered = /\d/.test(li[2]);
        const items = [];
        while (i < lines.length) {
          const m = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
          if (!m || /\d/.test(m[2]) !== ordered) break;
          const depth = Math.min(1, Math.floor(m[1].replace(/\t/g, "  ").length / 2));
          items.push(`<li>${depth ? "<ul>" : ""}${inline(m[3])}${depth ? "</ul>" : ""}</li>`);
          i++;
          /* 列表项里的续行(缩进的不是新条目)按同一项处理 */
          while (i < lines.length && lines[i].trim() && !/^(\s*)([-*+]|\d+[.)])\s+/.test(lines[i])) {
            items[items.length - 1] = items[items.length - 1].replace(/<\/li>$/, ` ${inline(lines[i].trim())}</li>`);
            i++;
          }
        }
        const tag = ordered ? "ol" : "ul";
        out.push(`<${tag}>${items.join("")}</${tag}>`);
        continue;
      }

      /* 普通段落:连续的普通行合成一段 */
      const buf = [line];
      i++;
      while (i < lines.length && lines[i].trim()
        && !/^\s*(#{1,6}\s|```|>|\s*([-*+]|\d+[.)])\s)/.test(lines[i])
        && !(lines[i].includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1]))) {
        buf.push(lines[i++]);
      }
      out.push(`<p>${inline(buf.join(" "))}</p>`);
    }
    return out.join("\n");
  }

  async function sqlQuery(stmt) {
    const data = await kernelJson("/api/query/sql", { stmt });
    return Array.isArray(data) ? data : [];
  }

  function sqlEscape(s) {
    return String(s).replace(/'/g, "''");
  }

  async function docTitle(docId) {
    const rows = await sqlQuery(
      `SELECT content FROM blocks WHERE type = 'd' AND id = '${sqlEscape(docId)}' LIMIT 1`
    );
    return rows.length && rows[0].content ? String(rows[0].content) : "";
  }

  async function docTitles(docIds) {
    const map = {};
    const ids = docIds.filter(Boolean);
    if (!ids.length) return map;
    const inList = ids.map((i) => `'${sqlEscape(i)}'`).join(",");
    try {
      const rows = await sqlQuery(
        `SELECT id, content FROM blocks WHERE type = 'd' AND id IN (${inList})`
      );
      rows.forEach((r) => { map[r.id] = String(r.content || ""); });
    } catch (e) {
      console.warn(`${NAME}: 查询文档标题失败`, e);
    }
    return map;
  }

  /* 文档在思源里的路径(/笔记本/文件夹/文档名):
     用来推 Hexo 那边的文章子目录 —— 思源里怎么分层,仓库里就怎么分层 */
  async function docHPath(docId) {
    try {
      const rows = await sqlQuery(
        `SELECT hpath FROM blocks WHERE type = 'd' AND id = '${sqlEscape(docId)}' LIMIT 1`
      );
      return rows.length && rows[0].hpath ? String(rows[0].hpath) : "";
    } catch (e) {
      return "";
    }
  }

  /* ============================================================
   * 文档的「笔记属性」= front-matter 的第一来源
   *
   * 用户在思源右侧「笔记属性」面板里加的字段,数据层存成 custom-xxx
   * (面板显示时会去掉 custom- 前缀);文档里的 #标签# 存在内置的 tags 上。
   * Hexo 那套字段就照这个来:
   *   title       → 文档标题(内置)
   *   date        → custom-date,没写就用发布当下的时间
   *   author      → custom-author,没写就用设置里的默认作者
   *   tags        → custom-tags / 内置 tags(即 #标签#)
   *   categories  → custom-categories,没写就用设置里的默认分类
   *   cover       → custom-cover,没写就用设置里的默认封面
   * 这样一篇文档的元信息跟着文档本身走,发布时不用每次重填一遍。
   * ============================================================ */

  /* 属性名候选:custom- 前缀与裸名都认,数组顺序即优先级 */
  const ATTR_KEYS = {
    title: ["custom-title"],
    date: ["custom-date"],
    author: ["custom-author", "author"],
    tags: ["custom-tags", "tags"],
    categories: ["custom-categories", "categories", "custom-category", "category"],
    cover: ["custom-cover", "cover", "custom-image", "image"],
  };

  /* 面板里显示的自定义属性名(给弹窗提示用:告诉用户缺的该叫什么) */
  const ATTR_LABELS = {
    date: "date",
    author: "author",
    tags: "tags",
    categories: "categories",
    cover: "cover",
  };

  /* 别的插件往 IAL 里塞的自定义属性前缀(日记 / 任务 / 轻迹 / 轻饰 / 思源内部…):
     这些跟博客无关,列元信息时一律滤掉,免得日记文档往 front-matter 里带一堆怪东西 */
  const ATTR_IGNORE_PREFIX = [
    "custom-dailynote", "custom-task-", "custom-lifelog", "custom-deco",
    "custom-sy-", "custom-riff-", "custom-review", "custom-widget", "custom-kanban",
  ];

  function knownAttrKeys() {
    const set = new Set();
    Object.keys(ATTR_KEYS).forEach((name) => ATTR_KEYS[name].forEach((k) => set.add(k)));
    return set;
  }

  /* front-matter 的标准字段:这些一律由文档属性(或设置里的默认值)提供,
     「常驻属性」里配了同名的也不认,免得两套规则打架 */
  const RESERVED_FM_KEYS = new Set(["title", "author", "date", "tags", "categories", "cover"]);

  /* 属性名合法字符:插件自己认的宽口径(字母数字下划线中划线 + 中文),
     首字符不能是数字。注意这只是「用户能不能输入」的闸门 ——
     能不能真写进思源,还要看下面 SIYUAN_ATTR_RE */
  const ATTR_KEY_RE = /^[A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5-]*$/;

  /* 思源内核(v3.8 起)真正接受的属性名:小写字母开头,只含小写字母 / 数字 / 连字符。
     像 swiper_index 这种带下划线的名字,setBlockAttrs 会被内核直接拒掉
     (「属性名只能包含小写英文字母、数字和连字符」)。这类名字改由插件自己保管,
     发布时照样写进 front-matter —— 见 _docExtras / data.docExtras */
  const SIYUAN_ATTR_RE = /^[a-z][a-z0-9-]*$/;

  /* 这个属性名思源存不下,要走插件侧 */
  function needLocalAttr(key) {
    const k = String(key || "").trim().replace(/^custom-/, "");
    return !!k && !SIYUAN_ATTR_RE.test(k);
  }

  /* 设置里「常驻属性」的清洗结果:名字空的行跳过,同名只留第一条,
     标准字段(title / date / tags… )跳过。
     **值空着也留着** —— 那表示「这一条我配了,但这篇还没填值」,
     发布弹窗的「笔记属性」里要照常显示成「没有值」,和 tags / cover 那些行一个样 */
  function fixedAttrRows(data) {
    const list = Array.isArray(data && data.hexoFixedAttrs) ? data.hexoFixedAttrs : [];
    const out = [];
    const seen = new Set();
    list.forEach((row) => {
      const key = String((row && row.key) || "").trim().replace(/^custom-/, "").trim();
      const value = String(row && row.value != null ? row.value : "").trim();
      if (!key) return;
      const low = key.toLowerCase();
      if (RESERVED_FM_KEYS.has(low) || seen.has(low)) return;
      seen.add(low);
      out.push({ key: key, value: value });
    });
    /* 顺序就按设置里排的那个顺序,不排序 —— 和列表上看到的一致 */
    return out;
  }

  /* 真正要写进 front-matter 的那份:值为空的跳过(空的 YAML 键写出来没意义,
     Hexo 那边也读不到东西),所以它只用于「写文件」与那边的日志计数 */
  function fixedAttrList(data) {
    return fixedAttrRows(data).filter((x) => x.value);
  }

  /* 除已知字段之外的自定义属性,原样透传进 front-matter ——
     用户在「笔记属性」里加什么,发布时就写什么(比如 abbrlink:
     他的 permalink 是 posts/:abbrlink.html,abbrlink 得由文档指定) */
  function extraDocAttrs(attrs) {
    const known = knownAttrKeys();
    const out = [];
    Object.keys(attrs || {}).forEach((k) => {
      if (!k.startsWith("custom-") || known.has(k)) return;
      if (ATTR_IGNORE_PREFIX.some((p) => k.startsWith(p))) return;
      const v = String(attrs[k] == null ? "" : attrs[k]).trim();
      if (!v) return;
      out.push({ key: k.slice(7), value: v });
    });
    out.sort((a, b) => a.key.localeCompare(b.key));
    return out;
  }

  function attrPick(attrs, keys) {
    for (const k of keys) {
      const v = attrs[k];
      if (v === undefined || v === null) continue;
      if (Array.isArray(v)) {
        const list = v.map((x) => String(x).trim()).filter(Boolean);
        if (list.length) return list.join(", ");
        continue;
      }
      const s = String(v).trim();
      if (s) return s;
    }
    return "";
  }

  /* 读一篇文档的笔记属性:只读接口,不抛错打断发布。
     注意 ok 这个标记 —— 「这篇文档没写属性」和「这次没读到」在接口层长得一模一样
     (都是空对象),但处理方式完全相反:前者照实显示空,后者必须留着上一次读到的值。
     以前没有这个区分,一次读失败就会把整张「笔记属性」卡刷成只剩常驻属性,
     看着就像「发布时加的属性全没了」。 */
  async function docPublishAttrs(docId) {
    let attrs = {};
    let ok = false;
    try {
      const res = await fetchSyncPost("/api/attr/getBlockAttrs", { id: docId });
      /* code 0 就算读到了 —— 文档一条属性都没写时 data 可能就是个空对象,
         那是「真的没有」,不是「没读到」 */
      if (res && res.code === 0) { attrs = res.data || {}; ok = true; }
    } catch (e) { /* 读不到就是读不到,下面用 ok 标出来 */ }
    const out = { raw: attrs, ok: ok, from: {} };
    Object.keys(ATTR_KEYS).forEach((name) => {
      out[name] = attrPick(attrs, ATTR_KEYS[name]);
      out.from[name] = out[name] ? "attr" : "";
    });
    /* 其余自定义属性原样带上(abbrlink 之类),发布时跟在 cover 后面写进 front-matter */
    out.extras = extraDocAttrs(attrs);
    return out;
  }

  /* 读笔记属性 + 一次重试。内核偶尔会因为正忙(SQL 锁 / 索引重建)回不来,
     隔 120ms 再问一次基本都能成;两次都不行的才认为「这次读不到」 */
  async function loadDocAttrsSafe(docId) {
    let last = null;
    for (let i = 0; i < 2; i++) {
      last = await docPublishAttrs(docId);
      if (last && last.ok) return last;
      if (i === 0) await new Promise((r) => setTimeout(r, 120));
    }
    return last;
  }

  /* 把一条属性写回文档(值清空 = 让思源删掉这条属性)。
     只回写 custom-* 这些自定义属性,绝不把 title / tags 之类的内置键带回去 ——
     setBlockAttrs 是按 key 合并的,但万一哪个版本做成了整体替换,
     带上内置键就会连文档标题一起改掉。

     写之前要「先读全量 custom-* 再整体写回」,所以两次写入撞在一起就会互相覆盖:
     比如「添加属性」那一行失焦触发的保存,正好压住发布前 flush 的那一批。
     这里用一个串行队列把读改写排成一队 —— 谁也别抢谁的中间态。 */
  let ATTR_SAVE_CHAIN = Promise.resolve();
  function saveDocAttr(docId, key, value) {
    const run = () => saveDocAttrNow(docId, key, value);
    const p = ATTR_SAVE_CHAIN.then(run, run);
    ATTR_SAVE_CHAIN = p.then(() => {}, () => {});
    return p;
  }

  async function saveDocAttrNow(docId, key, value) {
    if (!docId || !key) throw new Error("缺少文档 id 或属性名");
    const cur = await fetchSyncPost("/api/attr/getBlockAttrs", { id: docId });
    /* 读不到就别写:这一步是「读出全量 custom-* 再整体写回」,
       拿不到原有的那批却照写,等于拿一份残缺的名单去覆盖 —— 宁可报错让用户重试 */
    if (!cur || cur.code !== 0) {
      throw new Error((cur && cur.msg) || "读取文档属性失败,这次没有写入");
    }
    const raw = (cur && cur.data) || {};
    const attrs = {};
    Object.keys(raw).forEach((k) => {
      if (k.startsWith("custom-")) attrs[k] = raw[k];
    });
    attrs[key] = value == null ? "" : String(value).trim();
    const res = await fetchSyncPost("/api/attr/setBlockAttrs", { id: docId, attrs: attrs });
    if (!res || res.code !== 0) throw new Error((res && res.msg) || "写入文档属性失败");
    return attrs[key];
  }

  /* 最近更新的文档列表(发布页的文档选择器数据源) */
  async function listDocs(keyword) {
    const kw = sqlEscape(String(keyword || "").trim());
    const where = kw
      ? `AND content LIKE '%${kw}%'`
      : "";
    return sqlQuery(
      `SELECT id, content, updated FROM blocks
       WHERE type = 'd' ${where}
       ORDER BY updated DESC LIMIT 40`
    );
  }

  /* 文档的 #标签#(ial 里的 tags),预填到博客园标签 */
  async function docTagList(docId) {
    try {
      const attrs = await kernelJson("/api/attr/getBlockAttrs", { id: docId });
      const raw = attrs && attrs.tags ? String(attrs.tags) : "";
      return raw.split(/[,，]/).map((t) => t.trim()).filter(Boolean);
    } catch (e) {
      return [];
    }
  }

  /* 在文档树里打开(定位)某个文档 */
  function openDoc(app, docId) {
    if (typeof openTab === "function" && docId) {
      openTab({ app, doc: { id: docId } });
    }
  }

  /* ============================================================
   * 博客园 API 客户端
   * ============================================================ */

  function cnbAuthHeaders(pat) {
    return {
      Authorization: `Bearer ${pat}`,
      "Authorization-Type": "pat",
    };
  }

  /* —— 传输通道 ——
     浏览器的 fetch 与官方客户端的 node-fetch 请求特征不同(Electron 会多带
     Origin / Sec-Fetch-* 头、UA 与 TLS 指纹也不一样)。若 fetch 拿到 401,
     自动改用 Node 的 https 模块按官方客户端的方式重试一次;哪条通道打通就
     记住它,后续请求直接走。桌面端 nodeIntegration 开着,require 可用;
     鸿蒙 / 移动端没有 Node,回退到思源内核转发(kernel)。 */
  let CNB_VIA = "auto"; /* "auto" | "fetch" | "node" | "kernel" */

  /* 当前环境能不能用 Node 的 https 模块。桌面端(Electron)有;移动端 /
     浏览器访问内核时没有,有 Buffer 也不够,所以两个都要探。结果缓存,
     避免每次请求都试探一遍。 */
  let NODE_HTTP_OK = null;
  function hasNodeHttp() {
    if (NODE_HTTP_OK !== null) return NODE_HTTP_OK;
    NODE_HTTP_OK = false;
    if (typeof Buffer !== "undefined" && typeof require === "function") {
      try {
        const https = require("https");
        NODE_HTTP_OK = !!(https && typeof https.request === "function");
      } catch (e) { /* 没有 Node 模块 */ }
    }
    return NODE_HTTP_OK;
  }

  function nodeRequest(method, url, headers, bodyBuf) {
    return new Promise((resolve, reject) => {
      let https;
      try {
        https = require("https");
      } catch (e) {
        reject(new Error("Node https 模块不可用"));
        return;
      }
      let u;
      try {
        u = new URL(url);
      } catch (e) {
        reject(e);
        return;
      }
      const req = https.request({
        hostname: u.hostname,
        port: u.port || 443,
        path: u.pathname + u.search,
        method,
        headers: Object.assign({}, headers, bodyBuf ? { "Content-Length": bodyBuf.length } : {}),
      }, (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (c) => { data += c; });
        res.on("end", () => resolve({ status: res.statusCode, text: data }));
      });
      req.setTimeout(30000, () => req.destroy(new Error("请求超时(30 秒)")));
      req.on("error", (e) => reject(e));
      if (bodyBuf) req.write(bodyBuf);
      req.end();
    });
  }

  /* 统一请求(JSON):fetch 不行(401 或跨域被拦)时按环境回退 ——
     桌面端走 Node https,没有 Node 的移动端走思源内核转发 */
  async function cnbRequest(method, url, pat, body) {
    const headers = cnbAuthHeaders(pat);
    let payload = null;
    const init = { method, headers };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
      init.body = payload;
    }

    const viaNode = () => nodeRequest(method, url, headers, payload ? Buffer.from(payload, "utf8") : null);
    const viaKernel = () => kernelForward(method, url, headers, payload, 30000);
    const viaFallback = () => (hasNodeHttp() ? viaNode() : viaKernel());

    let resp;
    if (CNB_VIA === "node" || CNB_VIA === "kernel") {
      resp = CNB_VIA === "node" && hasNodeHttp() ? await viaNode() : await viaKernel();
    } else {
      try {
        const res = await window.fetch(url, init);
        resp = { status: res.status, text: await res.text() };
      } catch (e) {
        /* 跨域 / 网络层被拦:交给当前环境可用的回退通道 */
        resp = await viaFallback();
        CNB_VIA = hasNodeHttp() ? "node" : "kernel";
      }
      if (resp.status === 401 && CNB_VIA === "auto") {
        /* 换回退通道复核:同样 401 则问题在令牌(记住,不再重复试探);
           不一样则说明 fetch 请求特征被区别对待,以后都走回退通道 */
        try {
          const alt = await viaFallback();
          if (alt.status !== resp.status || alt.text) {
            resp = alt;
            CNB_VIA = hasNodeHttp() ? "node" : "kernel";
            console.info(`${NAME}:fetch 通道被拒但回退通道可用,后续博客园请求改走回退通道`);
          } else {
            CNB_VIA = "fetch";
          }
        } catch (e) {
          /* 回退通道不可用,保留 fetch 的结果 */
        }
      }
    }

    const text = resp.text || "";
    if (resp.status === 401) {
      const e = new Error("博客园令牌无效或已过期(401),请到「设置」重新登录");
      e.authFailed = true;
      throw e;
    }
    if (resp.status >= 400) {
      throw new Error(`${resp.status} ${text.slice(0, 200)}`.trim());
    }
    return text;
  }

  async function cnbGetJson(url, pat) {
    return JSON.parse(await cnbRequest("GET", url, pat));
  }

  /* 头像:MetaWeblog 返回的 blog 对象里根本没有头像字段,只能另想办法。
     这里用同一枚访问令牌去打开放接口(和老 PAT 客户端同一个 /users/v2):
     令牌被接受就顺带拿到 Avatar,不被接受(401)就安静跳过 —— 界面会退回首字头像。
     两个接口的字段风格不同,一并兼容(avatar / Avatar)。 */
  async function fetchCnbAvatar(token) {
    const t = sanitizeMetaToken(token);
    if (!t) return "";
    const pick = (o) => (o && (o.avatar || o.Avatar || o.avatarUrl || o.AvatarUrl)) || "";
    for (const url of [`${API_OPEN}/users/v2`, `${API_OPEN}/users`]) {
      try {
        const av = pick(JSON.parse(await cnbRequest("GET", url, t)));
        if (av) return fixUrl(String(av));
      } catch (e) {
        /* 401 / 网络问题都当「这条路走不通」,继续试下一个 */
      }
    }
    return "";
  }

  /* 账号信息:验证 PAT 是否可用,同时拿到博客地址(blogApp)。
     三级回落,尽可能让合法令牌连上:
       1. GET api.cnblogs.com/api/users/v2   —— 官方 JS 客户端同款;
       2. GET api.cnblogs.com/api/users      —— 官方 Rust 客户端同款,scope 要求可能更宽;
       3. GET write.cnblogs.com/api/settings —— 管理后端,受众不同。
          若只有它接受令牌,说明开放接口 scope 不全,但发布功能(全在 write 后端)不受影响。 */
  function normUserV2(u) {
    if (!u || u.userId == null) throw new Error("获取用户信息失败:userId 为空");
    return {
      userId: u.userId,
      displayName: u.displayName || "",
      blogApp: u.blogApp || "",
      avatar: u.avatar || "",
    };
  }

  function normUserV1(u) {
    const g = (o, k) => (o && o[k] !== undefined && o[k] !== null ? o[k] : undefined);
    const userId = g(u, "UserId") || g(u, "userId");
    if (!userId) throw new Error("获取用户信息失败:userId 为空");
    return {
      userId,
      displayName: g(u, "DisplayName") || g(u, "displayName") || "",
      blogApp: g(u, "BlogApp") || g(u, "blogApp") || "",
      avatar: g(u, "Avatar") || g(u, "avatar") || "",
    };
  }

  async function cnbUserInfoSmart(pat) {
    try {
      return { user: normUserV2(await cnbGetJson(`${API_OPEN}/users/v2`, pat)), via: "v2" };
    } catch (e) {
      if (!e.authFailed) throw e;
    }
    try {
      return { user: normUserV1(await cnbGetJson(`${API_OPEN}/users`, pat)), via: "v1" };
    } catch (e) {
      if (!e.authFailed) throw e;
    }
    const data = await cnbGetJson(`${API_WRITE}/settings`, pat);
    const bs = data && data.blogSite ? data.blogSite : {};
    const ex = data && data.extend ? data.extend : {};
    if (!bs.application && !(ex.blogId != null)) {
      throw new Error("获取博客设置失败:响应缺少 blogSite");
    }
    return {
      user: {
        userId: ex.blogId != null ? String(ex.blogId) : (bs.loginName || ""),
        displayName: bs.author || bs.title || bs.loginName || "",
        blogApp: bs.application || "",
        avatar: "",
      },
      via: "write",
    };
  }

  /* 取单篇博文的完整对象(getOne 返回 {blogPost, myConfig})。
     更新发布前先取它,把表单字段合并上去再整体保存 —— 与 vscode-cnb 相同,
     这样合集、发布日期等本插件不管理的字段不会被清掉 */
  async function cnbGetPostRaw(pat, postId) {
    const data = await cnbGetJson(`${API_WRITE}/posts/${postId}`, pat);
    return data && data.blogPost ? data.blogPost : null;
  }

  /* 新建博文的默认模板(GET /posts/-1),里面带 blogId / author 等账号级默认值 */
  async function cnbTemplatePost(pat) {
    const data = await cnbGetJson(`${API_WRITE}/posts/-1`, pat);
    return data && data.blogPost ? data.blogPost : null;
  }

  /* 随笔分类(个人分类)列表 */
  async function cnbCategories(pat) {
    const data = await cnbGetJson(`${API_WRITE}/v2/blog-category-types/1/categories`, pat);
    return data && Array.isArray(data.categories) ? data.categories : [];
  }

  /* 已有标签列表:GET /tags/list → PostTag[] {id, name} */
  async function cnbTags(pat) {
    const data = await cnbGetJson(`${API_WRITE}/tags/list`, pat);
    const arr = Array.isArray(data) ? data : (data && Array.isArray(data.tags) ? data.tags : []);
    return arr
      .map((t) => ({ id: t && t.id, name: t && (t.name || t.tagName || "") }))
      .filter((t) => t.name);
  }

  /* 合集列表:GET /collections/list(该接口无公开文档, vscode-cnb 只在保存时
     透传 collectionIds)。响应结构按常见形态容错解析:数组或 {collections|items|
     list|data|result: []},条目取 id|collectionId + title|name|collectionName。
     解析失败返回空数组,由调用方提示;更新发布时会先取原博文合并保存,
     所以即便读不到列表,博文已有的合集也不会丢。 */
  async function cnbCollections(pat) {
    let text;
    try {
      text = await cnbRequest("GET", `${API_WRITE}/collections/list`, pat);
    } catch (e) {
      if (e.authFailed) throw e;
      text = await cnbRequest("GET", `${API_WRITE}/collections`, pat);
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      return [];
    }
    let arr = null;
    if (Array.isArray(data)) {
      arr = data;
    } else if (data && typeof data === "object") {
      for (const key of ["collections", "items", "list", "data", "result", "rows"]) {
        if (Array.isArray(data[key])) { arr = data[key]; break; }
      }
    }
    if (!arr) return [];
    return arr
      .map((c) => ({
        id: c && (c.id !== undefined ? c.id : c.collectionId),
        title: c && (c.title || c.name || c.collectionName || ""),
      }))
      .filter((c) => typeof c.id === "number" && c.id > 0 && c.title);
  }

  /* 创建 / 更新博文:POST /posts,id=-1 新建,id>0 更新(与 vscode-cnb 相同) */
  async function cnbSavePost(pat, post) {
    const text = await cnbRequest("POST", `${API_WRITE}/posts`, pat, post);
    const resp = JSON.parse(text);
    if (!resp || !resp.id || resp.id <= 0) {
      throw new Error("发布失败:接口没有返回有效的博文 id");
    }
    return resp;
  }

  /* 图片上传:multipart 字段名固定 image,响应体就是图片 URL(vscode-cnb 同款)。
     fetch 通道用 FormData;被 401 拒时(或已确定走 Node 通道时)用手工拼装的
     multipart 经 Node 通道发送,行为与官方客户端一致 */
  function nodeMultipartBody(fieldName, fileName, mime, bytes) {
    const boundary = "----LightgardenBoundary" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${fileName}"\r\nContent-Type: ${mime}\r\n\r\n`,
      "utf8"
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
    return {
      contentType: `multipart/form-data; boundary=${boundary}`,
      body: Buffer.concat([head, Buffer.from(new Uint8Array(bytes)), tail]),
    };
  }

  function uploadResult(text, status) {
    if (status === 401) {
      const e = new Error("博客园令牌无效或已过期(401),请到「设置」重新登录");
      e.authFailed = true;
      throw e;
    }
    if (status >= 400) {
      throw new Error(`${status} ${String(text || "").slice(0, 200)}`.trim());
    }
    const url = String(text || "").trim();
    if (!url) throw new Error("图片上传失败:响应为空");
    return fixUrl(url);
  }

  async function cnbUploadImage(pat, fileName, mime, bytes) {
    const url = `${API_WRITE}/posts/body/images`;
    const auth = cnbAuthHeaders(pat);

    if (CNB_VIA !== "node") {
      try {
        const form = new FormData();
        form.append("image", new Blob([bytes], { type: mime }), fileName);
        const res = await window.fetch(url, { method: "POST", headers: auth, body: form });
        const text = await res.text();
        if (res.status !== 401) return uploadResult(text, res.status);
      } catch (e) {
        if (e.authFailed) throw e; /* fetch 通道明确 401 且 Node 已不可用时直接抛 */
        /* 其他异常落到 Node 通道再试 */
      }
    }

    const mp = nodeMultipartBody("image", fileName, mime, bytes);
    const r = await nodeRequest("POST", url, Object.assign({}, auth, { "Content-Type": mp.contentType }), mp.body);
    return uploadResult(r.text, r.status);
  }

  /* 令牌清洗:复制时带上的 Bearer 前缀、空格换行(含全角)、引号、逗号都剥掉。
     常见的「明明复制了却 401」就是这些看不见的字符造成的 */
  function sanitizePat(input) {
    /* 顺序很重要:必须先把空格换行引号清干净,再剥 Bearer 前缀。
       反过来的话,粘贴 " Bearer xxx" 这种前面带空格的常见写法时,
       行首是空格,^bearer 匹配不到,前缀就被并进令牌里,结果必然 401。 */
    return String(input || "")
      .replace(/[\s"'“”‘’,，]+/g, "")
      .replace(/^bearer[:：]*/i, "");
  }

  /* 网络诊断:不带令牌探测 api.cnblogs.com 是否可达(预期返回 401)。
     拿得到任何 HTTP 响应 = 网络通;抛异常 = 网络/代理层有问题 */
  async function cnbProbeApi() {
    try {
      const res = await window.fetch(`${API_OPEN}/users`, { method: "GET" });
      const ct = res.headers.get("content-type") || "";
      let body = "";
      try { body = (await res.text()).slice(0, 120); } catch (e) { /* 忽略 */ }
      return { reachable: true, status: res.status, contentType: ct, body };
    } catch (e) {
      return { reachable: false, err: errText(e) };
    }
  }

  /* ============================================================
   * MetaWeblog 客户端
   *
   * 博客园的 MetaWeblog 令牌是长期凭据,不能按 PAT 的 Bearer 方式发送。
   * 下面保留 cnb* 函数名,让发布页的调用代码继续复用,但实际请求统一走
   * XML-RPC。这样旧版本的 PAT 客户端代码仍能平滑升级,新登录只保存地址、
   * 用户名和 MetaWeblog 访问令牌。
   * ============================================================ */

  let META_RPC_VIA = "auto"; /* "auto" | "fetch" | "node" | "kernel" */

  function sanitizeMetaToken(input) {
    return String(input || "")
      .trim()
      .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
      .trim();
  }

  function normalizeMetaEndpoint(input) {
    let value = String(input || "").trim().replace(/["'“”‘’]+/g, "");
    value = value.replace(/\/+$/, "");
    if (!value) return "";
    if (!/^https?:\/\//i.test(value)) value = `https://${value}`;
    try {
      const u = new URL(value);
      if (u.protocol !== "http:" && u.protocol !== "https:") return "";
      return u.toString().replace(/\/+$/, "");
    } catch (e) {
      return "";
    }
  }

  function metaAuth(input) {
    const src = input && typeof input === "object" ? input : { token: input };
    return {
      endpoint: normalizeMetaEndpoint(src.endpoint || src.metaEndpoint),
      username: String(src.username || src.metaUsername || "").trim(),
      token: sanitizeMetaToken(src.token || src.pat),
      blogId: src.blogId != null ? String(src.blogId) : "",
      blogApp: String(src.blogApp || "").trim(),
    };
  }

  function xmlEscape(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  /* XML-RPC 里有些参数要的是 <base64> 而不是 <string>(MetaWeblog 的
     newMediaObject.bits 就是二进制)—— 用一个显式标记包一下,
     否则 xmlRpcValue 会按普通字符串发出去,服务端解出来是 0 字节,
     博客园就回「请不要上传空文件」 */
  function xmlRpcBase64(b64) {
    return { __xmlRpcRaw: `<base64>${String(b64 || "")}</base64>` };
  }

  function xmlRpcValue(value) {
    if (value == null) return "<nil/>";
    if (typeof value === "object" && typeof value.__xmlRpcRaw === "string") return value.__xmlRpcRaw;
    if (typeof value === "boolean") return `<boolean>${value ? 1 : 0}</boolean>`;
    if (typeof value === "number") {
      return Number.isInteger(value) ? `<int>${value}</int>` : `<double>${value}</double>`;
    }
    if (Array.isArray(value)) {
      return `<array><data>${value.map((v) => `<value>${xmlRpcValue(v)}</value>`).join("")}</data></array>`;
    }
    if (typeof value === "object") {
      return `<struct>${Object.keys(value).map((key) =>
        `<member><name>${xmlEscape(key)}</name><value>${xmlRpcValue(value[key])}</value></member>`
      ).join("")}</struct>`;
    }
    return `<string>${xmlEscape(value)}</string>`;
  }

  function xmlRpcCallXml(method, params) {
    return `<?xml version="1.0" encoding="UTF-8"?>` +
      `<methodCall><methodName>${xmlEscape(method)}</methodName><params>` +
      params.map((p) => `<param><value>${xmlRpcValue(p)}</value></param>`).join("") +
      `</params></methodCall>`;
  }

  function xmlFirstElement(node) {
    return Array.from(node && node.childNodes ? node.childNodes : [])
      .find((child) => child.nodeType === 1) || null;
  }

  function parseXmlRpcValue(valueNode) {
    const typeNode = xmlFirstElement(valueNode);
    if (!typeNode) return valueNode ? valueNode.textContent || "" : "";
    const text = typeNode.textContent || "";
    switch (String(typeNode.localName || typeNode.nodeName || "").toLowerCase()) {
      case "int":
      case "i4":
      case "i8": return Number.parseInt(text, 10);
      case "double": return Number.parseFloat(text);
      case "boolean": return text === "1" || text.toLowerCase() === "true";
      case "array": {
        const data = Array.from(typeNode.childNodes || []).find((n) => n.nodeType === 1 &&
          String(n.localName || n.nodeName || "").toLowerCase() === "data");
        return data ? Array.from(data.childNodes || [])
          .filter((n) => n.nodeType === 1 && String(n.localName || n.nodeName || "").toLowerCase() === "value")
          .map(parseXmlRpcValue) : [];
      }
      case "struct": {
        const out = {};
        Array.from(typeNode.childNodes || [])
          .filter((n) => n.nodeType === 1 && String(n.localName || n.nodeName || "").toLowerCase() === "member")
          .forEach((member) => {
            const name = Array.from(member.childNodes || []).find((n) => n.nodeType === 1 &&
              String(n.localName || n.nodeName || "").toLowerCase() === "name");
            const value = Array.from(member.childNodes || []).find((n) => n.nodeType === 1 &&
              String(n.localName || n.nodeName || "").toLowerCase() === "value");
            if (name && value) out[name.textContent || ""] = parseXmlRpcValue(value);
          });
        return out;
      }
      case "nil": return null;
      default: return text;
    }
  }

  /* 博客园对「自己没实现的 XML-RPC 方法」不会回 -32601,而是统一抛
     faultCode=1 + "Failed to handle XmlRpcService call"。这是方法不存在,
     既不是网络问题也不是令牌问题,必须单独标出来,否则会被当成一般错误
     直接暴露给用户(也挡住调用方的降级重试)。 */
  function isUnsupportedRpcFault(message) {
    return /Failed to handle XmlRpcService call|does not implement|unknown method/i.test(String(message || ""));
  }

  function parseXmlRpcResponse(text, method) {
    const Parser = (typeof DOMParser === "function" ? DOMParser : window.DOMParser);
    if (!Parser) throw new Error("当前环境不支持 XML-RPC 响应解析");
    const doc = new Parser().parseFromString(String(text || ""), "text/xml");
    if (doc.getElementsByTagName("parsererror").length) {
      throw new Error("博客园返回了无法解析的 XML");
    }
    const fault = doc.getElementsByTagName("fault")[0];
    if (fault) {
      const value = Array.from(fault.childNodes || []).find((n) => n.nodeType === 1 &&
        String(n.localName || n.nodeName || "").toLowerCase() === "value");
      const detail = value ? parseXmlRpcValue(value) : {};
      const code = Number(detail && detail.faultCode);
      const raw = detail && detail.faultString ? String(detail.faultString) : "MetaWeblog 请求失败";
      const unsupported = isUnsupportedRpcFault(raw);
      const message = unsupported && method
        ? `博客园没有实现 ${method} 接口`
        : raw;
      const e = new Error(message);
      e.faultString = raw;
      e.faultCode = Number.isFinite(code) ? code : 0;
      e.unsupported = unsupported;
      e.authFailed = !unsupported && (code === 401 || code === 403 || code === -32602 ||
        /认证|授权|密码|令牌|登录|unauthor|forbidden|password|token|login/i.test(raw));
      throw e;
    }
    const value = doc.getElementsByTagName("value")[0];
    return value ? parseXmlRpcValue(value) : null;
  }

  function metaAuthError(status, text) {
    const e = new Error(status === 401 || status === 403
      ? `MetaWeblog 访问令牌无效(${status})`
      : `${status} ${String(text || "").slice(0, 200)}`.trim());
    e.authFailed = status === 401 || status === 403;
    return e;
  }

  async function metaRpc(authInput, method, params) {
    const auth = metaAuth(authInput);
    if (!auth.endpoint) throw new Error("请填写 MetaWeblog 访问地址");
    const payload = xmlRpcCallXml(method, params);
    const headers = { "Content-Type": "text/xml; charset=utf-8", Accept: "text/xml" };
    const viaNode = () => nodeRequest("POST", auth.endpoint, headers, Buffer.from(payload, "utf8"));
    const viaKernel = () => kernelForward("POST", auth.endpoint, headers, payload, 30000);
    const viaFallback = () => (hasNodeHttp() ? viaNode() : viaKernel());
    let response;
    const doFetch = async () => {
      const res = await window.fetch(auth.endpoint, { method: "POST", headers, body: payload });
      return { status: res.status, text: await res.text() };
    };
    if (META_RPC_VIA === "node" || META_RPC_VIA === "kernel") {
      response = META_RPC_VIA === "node" && hasNodeHttp() ? await viaNode() : await viaKernel();
    } else {
      try {
        response = await doFetch();
        if (response.status >= 400) {
          const alt = await viaFallback();
          if (alt.status !== response.status || alt.text) {
            response = alt;
            META_RPC_VIA = hasNodeHttp() ? "node" : "kernel";
          }
        } else {
          META_RPC_VIA = "fetch";
        }
      } catch (e) {
        response = await viaFallback();
        META_RPC_VIA = hasNodeHttp() ? "node" : "kernel";
      }
    }
    if (!response || response.status >= 400) throw metaAuthError(response && response.status, response && response.text);
    return parseXmlRpcResponse(response.text, method);
  }

  function metaBlogApp(url, endpoint) {
    const text = String(url || endpoint || "");
    const m = text.match(/cnblogs\.com\/([^/?#]+)/i);
    if (m && m[1] && !/^metaweblog$/i.test(m[1])) return m[1];
    const last = text.match(/\/([^/?#]+)\/?$/);
    return last && last[1] && !/^metaweblog$/i.test(last[1]) ? last[1] : "";
  }

  async function cnbUserInfoSmart(authInput) {
    const auth = metaAuth(authInput);
    if (!auth.username) throw new Error("请填写 MetaWeblog 用户名");
    if (!auth.token) throw new Error("请填写 MetaWeblog 访问令牌");
    let blogs;
    try {
      blogs = await metaRpc(auth, "blogger.getUsersBlogs", ["", auth.username, auth.token]);
    } catch (e) {
      if (e.authFailed || !/method|方法|not found|不存在/i.test(errText(e))) throw e;
      blogs = await metaRpc(auth, "metaWeblog.getUsersBlogs", ["", auth.username, auth.token]);
    }
    const blog = Array.isArray(blogs) ? blogs[0] : blogs;
    if (!blog || typeof blog !== "object") throw new Error("登录成功但博客园没有返回博客信息");
    const blogApp = metaBlogApp(metaPickField(blog, ["url", "homepage", "blogurl"]), auth.endpoint);
    /* blogid:博客园的 MetaWeblog 要的是「博客地址里那一段」(blogApp),
       部分实现会回数值 id。服务器没给就用 blogApp 兜底 —— 后面
       newPost / getCategories / newMediaObject 全靠这个值 */
    const rawId = metaPickField(blog, ["blogid", "blog_id", "id", "blogapp"]);
    const blogId = String(rawId != null ? rawId : (blogApp || ""));
    /* MetaWeblog 不带头像:顺路问一下开放接口,拿得到就带上(拿不到不影响登录) */
    let avatar = "";
    try { avatar = await fetchCnbAvatar(auth.token); } catch (e) { avatar = ""; }
    return {
      user: {
        userId: blogId || auth.username,
        blogId,
        displayName: String(metaPickField(blog, ["blogname", "name", "title", "blogapp"]) || auth.username),
        blogApp,
        avatar,
      },
      via: "metaweblog",
    };
  }

  async function cnbGetPostRaw(authInput, postId) {
    return metaRpc(authInput, "metaWeblog.getPost", [String(postId), metaAuth(authInput).username, metaAuth(authInput).token]);
  }

  async function cnbTemplatePost() {
    /* MetaWeblog 没有 /posts/-1 模板接口,发布时直接使用标准字段。 */
    return null;
  }

  /* —— 分类结构归一 ——
     MetaWeblog 规范只约定 title/description,WordPress 风格用
     categoryId/categoryName,博客园实际返回的字段名还可能大小写不一致。
     这里按「忽略大小写、多个候选字段取第一个非空」的方式挑值;
     拿不到 id 时用标题当键 —— 发布时本来就是按标题提交分类,
     所以标题做键同样能正确回填和回显。 */
  function metaPickField(obj, keys) {
    if (!obj || typeof obj !== "object") return undefined;
    const lower = {};
    Object.keys(obj).forEach((key) => { lower[key.toLowerCase()] = obj[key]; });
    for (const key of keys) {
      const v = lower[key];
      if (v != null && String(v).trim() !== "") return v;
    }
    return undefined;
  }

  /* —— 博客园分类的前缀标记 ——
     metaWeblog.getCategories 会把「个人随笔分类」和「网站分类(站务区)」混在
     一个数组里返回,靠标题前缀区分:个人分类是 [随笔分类]xxx / 【随笔分类】xxx,
     网站分类是 「网站分类」xxx。发布表单里只该出现个人分类,前缀也要剥掉,
     否则下拉里会混进一堆 .NET新手区 / ASP.NET 这类站点栏目。 */
  const CNB_CAT_PRIVATE = /^\s*[\[【「《]\s*随笔分类\s*[\]】」》]\s*/;
  const CNB_CAT_SITE = /^\s*[\[【「《]\s*(?:网站分类|站务分类|博文分类)\s*[\]】」》]\s*/;

  function normalizeMetaCategories(input) {
    const arr = Array.isArray(input) ? input : (input ? [input] : []);
    const items = [];
    arr.forEach((item) => {
      if (item == null) return;
      if (typeof item !== "object") {
        const raw = String(item).trim();
        if (raw) items.push({ raw, id: undefined });
        return;
      }
      const raw = metaPickField(item, ["title", "categoryname", "name", "categorytitle", "text", "description"]);
      if (raw == null || String(raw).trim() === "") return;
      items.push({ raw: String(raw).trim(), id: metaPickField(item, ["categoryid", "category_id", "id", "value"]) });
    });

    /* 只要有一项带博客园的前缀标记,就说明这份列表是「个人 + 网站」混排的:
       此时只保留个人分类。没有任何标记(WordPress 风格 / 自建网关)时原样保留。 */
    const marked = items.some((it) => CNB_CAT_PRIVATE.test(it.raw) || CNB_CAT_SITE.test(it.raw));
    const out = [];
    items.forEach((it) => {
      if (marked && !CNB_CAT_PRIVATE.test(it.raw)) return;
      const title = marked ? it.raw.replace(CNB_CAT_PRIVATE, "") : it.raw;
      if (!title) return;
      out.push({
        categoryId: String(it.id != null ? it.id : title),
        title,
        /* 提交给博客园时用服务端给的原值(带前缀)—— 它对这两种分类是靠前缀
           区分的,剥掉前缀反而可能被当成新分类建出来 */
        rawTitle: it.raw,
      });
    });
    return out;
  }

  async function cnbCategories(authInput) {
    const auth = metaAuth(authInput);
    if (!auth.username || !auth.token) return [];
    const blogId = auth.blogId || auth.blogApp || "";
    /* 博客园的 XML-RPC 只实现了 MetaWeblog 那一套:mt.getCategoryList
       (Movable Type)、wp.getCategories(WordPress)都会被回
       "Failed to handle XmlRpcService call" 的 fault,不是令牌问题。
       正确的接口是 metaWeblog.getCategories(blogid, username, token)。 */
    let list;
    try {
      list = await metaRpc(auth, "metaWeblog.getCategories", [blogId, auth.username, auth.token]);
    } catch (e) {
      if (e.authFailed) throw e;
      if (!e.unsupported) throw e;
      /* 自建 / 第三方 XML-RPC 网关若只认 Movable Type 的方法,降级再试一次 */
      list = await metaRpc(auth, "mt.getCategoryList", [blogId, auth.username, auth.token]);
    }
    return normalizeMetaCategories(list);
  }

  /* 最近多少篇博文用来收集标签(MetaWeblog 没有「列出标签」的方法,
     只能从已发布博文的 mt_keywords 里反推)。30 篇足够覆盖常用标签,
     再多就要拖几百 KB 正文了 */
  const CNB_TAG_SCAN_POSTS = 30;

  async function cnbTags(authInput) {
    const auth = metaAuth(authInput);
    if (!auth.username || !auth.token) return [];
    const blogId = auth.blogId || auth.blogApp || "";
    let posts;
    try {
      posts = await metaRpc(auth, "metaWeblog.getRecentPosts",
        [blogId, auth.username, auth.token, CNB_TAG_SCAN_POSTS]);
    } catch (e) {
      if (e.authFailed) throw e;
      /* 方法不可用 / 参数不被接受时静默降级:标签本来就能手输 */
      return [];
    }
    const set = new Set();
    (Array.isArray(posts) ? posts : []).forEach((post) => {
      const kw = metaPickField(post, ["mt_keywords", "mtkeywords", "keywords", "tags"]);
      if (kw == null) return;
      String(Array.isArray(kw) ? kw.join(",") : kw).split(/[,，;；]/).forEach((t) => {
        const v = t.trim();
        if (v) set.add(v);
      });
    });
    return [...set]
      .sort((a, b) => a.localeCompare(b, "zh"))
      .map((name) => ({ id: name, name }));
  }

  /* 写后台 REST 接口(合集只有这一支能读)。默认走 Node 通道避开 CORS,
     没有 Node 通道时退回 fetch;请求失败一律交给调用方降级 */
  const CNB_WRITE_API = "https://write.cnblogs.com/api";

  async function cnbRestJson(path, token) {
    const url = `${CNB_WRITE_API}${path}`;
    const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
    let res;
    if (hasNodeHttp()) {
      try {
        /* 桌面端优先走 Node 通道:write.cnblogs.com 没给跨域头,浏览器的 fetch
           会被 CORS 直接拦掉(拿不到状态码,只能当异常处理) */
        res = await nodeRequest("GET", url, headers, null);
      } catch (e) {
        const r = await window.fetch(url, { method: "GET", headers });
        res = { status: r.status, text: await r.text() };
      }
    } else {
      /* 移动端:先走内核转发(没有 CORS),内核也失败再退回 fetch */
      try {
        res = await kernelForward("GET", url, headers, null, 30000);
      } catch (e) {
        const r = await window.fetch(url, { method: "GET", headers });
        res = { status: r.status, text: await r.text() };
      }
    }
    if (res.status >= 400) throw new Error(`${res.status} ${String(res.text || "").slice(0, 120)}`.trim());
    try { return JSON.parse(res.text); } catch (e) { return null; }
  }

  function pickCollectionList(data) {
    let arr = null;
    if (Array.isArray(data)) {
      arr = data;
    } else if (data && typeof data === "object") {
      for (const key of ["collections", "items", "list", "data", "result", "rows"]) {
        if (Array.isArray(data[key])) { arr = data[key]; break; }
      }
    }
    if (!arr) return [];
    return arr
      .map((c) => ({
        id: c && (c.id !== undefined ? c.id : c.collectionId),
        title: c && (c.title || c.name || c.collectionName || c.titleName || ""),
      }))
      .filter((c) => c.id != null && String(c.id) !== "" && c.title);
  }

  async function cnbCollections(authInput) {
    const auth = metaAuth(authInput);
    /* MetaWeblog 没有合集接口,合集只存在于博客园写后台。这里用同一枚访问
       令牌试一次:令牌若被接受就能在发布时选合集,不被接受就安静返回空,
       由界面说明「只保留博文已有合集」 */
    if (!auth.token) return [];
    let data;
    try {
      data = await cnbRestJson("/collections/list", auth.token);
    } catch (e) {
      try {
        data = await cnbRestJson("/collections", auth.token);
      } catch (e2) {
        return [];
      }
    }
    return pickCollectionList(data);
  }

  /* 按标题在最近博文里找同一篇 —— MetaWeblog 没有「按标题查」的接口,只能这样。
     用在「本地记的 postId 已经失效、但服务端其实有同标题博文」的情况:
     这时新建会被博客园拦下(相同标题的博文已存在),必须把真正的 id 找回来走更新 */
  const CNB_TITLE_LOOKUP_POSTS = 100;

  function cnbDocMarker(docId) {
    const id = String(docId || "").trim();
    return id ? `<!-- qingzhou-doc:${id} -->` : "";
  }

  /* 在正文尾部放一个 HTML 注释形式的隐藏标记:以后就算改了标题、本地关联又丢了,
     也能在服务端凭 docId 找回原来那篇博文走更新。保存前先清掉旧标记,防重复叠加 */
  function cnbBodyWithMarker(bodyHtml, docId) {
    const marker = cnbDocMarker(docId);
    const clean = String(bodyHtml || "").replace(/<!--\s*qingzhou-doc:[^>]*-->/g, "").trimEnd();
    return marker ? `${clean}\n${marker}` : clean;
  }

  async function cnbFindPostByTitle(authInput, title) {
    const auth = metaAuth(authInput);
    const want = String(title || "").trim();
    if (!want) return null;
    const blogId = auth.blogId || auth.blogApp || "";
    let posts;
    try {
      posts = await metaRpc(auth, "metaWeblog.getRecentPosts",
        [blogId, auth.username, auth.token, CNB_TITLE_LOOKUP_POSTS]);
    } catch (e) {
      return null;
    }
    const hit = (Array.isArray(posts) ? posts : [])
      .find((p) => String(metaPickField(p, ["title"]) || "").trim() === want);
    if (!hit) return null;
    const id = metaPickField(hit, ["postid", "post_id", "id"]);
    if (id == null || String(id).trim() === "") return null;
    return { id, post: hit };
  }

  /* 按「正文标记 → 完全同名」的顺序在最近博文里找本篇对应的那一篇:
     本地 mapping 丢了也能找回原来的博文,更新不会变成新建 */
  async function cnbFindPostForDoc(authInput, title, docId) {
    const auth = metaAuth(authInput);
    const want = String(title || "").trim();
    const marker = cnbDocMarker(docId);
    if (!marker && !want) return null;
    const blogId = auth.blogId || auth.blogApp || "";
    let posts;
    try {
      posts = await metaRpc(auth, "metaWeblog.getRecentPosts",
        [blogId, auth.username, auth.token, CNB_TITLE_LOOKUP_POSTS]);
    } catch (e) {
      return null;
    }
    const list = Array.isArray(posts) ? posts : [];
    const bodyOf = (p) => String(metaPickField(p, ["description", "postBody", "body"]) || "");
    let hit = null;
    let by = "";
    if (marker) {
      hit = list.find((p) => bodyOf(p).includes(marker));
      if (hit) by = "marker";
    }
    if (!hit && want) {
      hit = list.find((p) => String(metaPickField(p, ["title"]) || "").trim() === want);
      if (hit) by = "title";
    }
    if (!hit) return null;
    const id = metaPickField(hit, ["postid", "post_id", "id"]);
    if (id == null || String(id).trim() === "") return null;
    const url = metaPickField(hit, ["link", "url", "permaLink"]) || "";
    return { id, url: url ? fixUrl(url) : "", by };
  }

  function dupTitleHint(title) {
    const t = String(title || "").trim().slice(0, 40);
    return `服务端已有同名博文「${t}」,但最近 ${CNB_TITLE_LOOKUP_POSTS} 篇里没找到它的 ID:`
      + "请到博客园后台删掉旧的,或者改个标题再发";
  }

  async function cnbSavePost(authInput, post) {
    const auth = metaAuth(authInput);
    const blogId = auth.blogId || auth.blogApp || "";
    if (!blogId) throw new Error("账号信息缺少博客 ID,请重新登录");
    let categories = [];
    if (Array.isArray(post.categoryIds) && post.categoryIds.length) {
      try {
        const all = await cnbCategories(auth);
        const wanted = new Set(post.categoryIds.map((id) => String(id)));
        /* 选中的可能是 categoryId,也可能是(博客园未返回 id 时)用标题做的键。
           提交用 rawTitle:博客园靠 [随笔分类] 这类前缀区分分类归属 */
        categories = all
          .filter((c) => wanted.has(String(c.categoryId)) || wanted.has(String(c.title)) ||
            wanted.has(String(c.rawTitle || "")))
          .map((c) => c.rawTitle || c.title);
      } catch (e) {
        if (e.authFailed) throw e;
      }
    }
    const struct = {
      title: String(post.title || ""),
      description: String(post.postBody || ""),
      mt_excerpt: String(post.description || ""),
      mt_keywords: Array.isArray(post.tags) ? post.tags.join(",") : "",
      categories,
      /* 正文已经转成 HTML(见 _publishToCnblogs 里的 mdToHtml),
         这里要显式给 false:给 true 的话博客园会按 Markdown 解析 HTML 源码 */
      isMarkdown: post.isMarkdown === true,
    };
    const publish = !post.isDraft;
    const editAt = (id) => metaRpc(auth, "metaWeblog.editPost", [String(id), auth.username, auth.token, struct, publish]);
    const createNew = () => metaRpc(auth, "metaWeblog.newPost", [blogId, auth.username, auth.token, struct, publish]);
    const isMissing = (e) => !e.authFailed &&
      /不存在|not\s*exist|no\s*such|invalid\s*post|找不到/i.test(errText(e));
    const isDupTitle = (e) => !e.authFailed &&
      /相同标题|标题.{0,4}已存在|duplicate|already\s*exist|repeated/i.test(errText(e));

    /* 服务端有同标题博文时,博客园不让新建。这通常说明本地记的 postId 失效了
       (博文被删后重建、或换了博客),把真正的 id 找回来走更新 */
    const recoverByTitle = async () => {
      const found = await cnbFindPostByTitle(auth, struct.title);
      return found ? found.id : null;
    };

    let result;
    let recovered = false;
    /* 走「更新」时记下更新的是哪一篇:editPost 按规范只回 true/false,不回 id */
    let editedId = null;
    const doEdit = async (id) => {
      const r = await editAt(id);
      editedId = id;
      return r;
    };

    if (Number(post.id) > 0) {
      try {
        result = await doEdit(post.id);
      } catch (e) {
        if (!isMissing(e)) throw e;
        /* 原 id 那篇没了:先按标题找回同名博文(有就更新它),真没有才新建 */
        const foundId = await recoverByTitle();
        if (foundId != null) {
          result = await doEdit(foundId);
          recovered = true;
        } else {
          try {
            result = await createNew();
          } catch (e2) {
            if (!isDupTitle(e2)) throw e2;
            const again = await recoverByTitle();
            if (again == null) throw new Error(dupTitleHint(struct.title));
            result = await doEdit(again);
            recovered = true;
          }
        }
      }
    } else {
      try {
        result = await createNew();
      } catch (e) {
        if (!isDupTitle(e)) throw e;
        const foundId = await recoverByTitle();
        if (foundId == null) throw new Error(dupTitleHint(struct.title));
        result = await doEdit(foundId);
        recovered = true;
      }
    }

    /* 拿博文 ID:
       · 更新 —— 用我们更新时传进去的那个 id(editPost 只回布尔成功标记,
         老代码把 true 当成 id 用,Number(true) === 1,于是本地关联被写成 postId=1,
         下一次更新就报「您要寻找的随笔不存在」)
       · 新建 —— newPost 回的就是新博文 id(字符串) */
    let id = editedId;
    if (id == null) {
      id = (typeof result === "object" && result)
        ? (result.id || result.postid || result.postId)
        : result;
    }
    if (typeof id === "boolean" || id == null || String(id).trim() === "") {
      /* 服务端只回了成功标记:按标题再找一次,还是找不到就明确报出来,别写脏 mapping */
      const found = await cnbFindPostByTitle(auth, struct.title);
      id = found ? found.id : null;
      if (found) recovered = true;
    }
    if (id == null || String(id).trim() === "") {
      throw new Error("发布请求已成功,但服务端没有返回博文 ID —— 先到博客园确认这篇是否已经发出,再重新登录一次插件试试");
    }
    const url = (typeof result === "object" && result && result.url)
      ? result.url
      : (auth.blogApp ? `https://www.cnblogs.com/${auth.blogApp}/p/${id}.html` : "");
    return { id: Number(id) || id, url, recovered };
  }

  function bytesToBase64(bytes) {
    if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
    let binary = "";
    const data = new Uint8Array(bytes);
    for (let i = 0; i < data.length; i += 0x8000) {
      binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  }

  async function cnbUploadImage(authInput, fileName, mime, bytes) {
    const auth = metaAuth(authInput);
    const blogId = auth.blogId || auth.blogApp || "";
    if (!blogId) throw new Error("账号信息缺少博客 ID,请重新登录");
    if (!bytes || !bytes.byteLength) throw new Error("图片内容为空(源文件读不到)");
    const b64 = bytesToBase64(bytes);
    /* bits 按 MetaWeblog 规范用 <base64> 发;个别自建网关只认 <string> 里的
       base64,所以真失败时再原样(字符串)重试一次 */
    const call = (bits) => metaRpc(auth, "metaWeblog.newMediaObject",
      [blogId, auth.username, auth.token, { name: fileName, type: mime, bits }]);
    let result;
    try {
      result = await call(xmlRpcBase64(b64));
    } catch (e) {
      if (e.authFailed) throw e;
      try {
        result = await call(b64);
      } catch (e2) {
        if (e2.authFailed) throw e2;
        /* 两种报文格式都被拒:把两边的原始说法都带上,方便判断是服务端问题还是格式问题 */
        throw new Error(`图片上传被拒(base64 / 字符串两种格式都试过):${errText(e2)}`);
      }
    }
    const url = typeof result === "object" && result ? result.url : result;
    if (!url) throw new Error("图片上传失败:MetaWeblog 没有返回图片地址");
    return fixUrl(url);
  }

  async function cnbProbeApi(authInput) {
    const auth = metaAuth(authInput);
    const url = auth.endpoint || "https://rpc.cnblogs.com";
    try {
      const res = await window.fetch(url, { method: "GET" });
      return { reachable: true, status: res.status };
    } catch (e) {
      /* 浏览器 fetch 被跨域拦下时,改由内核探测一次 */
      try {
        const res = await kernelForward("GET", url, {}, null, 20000);
        return { reachable: true, status: res.status };
      } catch (e2) {
        return { reachable: false, err: errText(e2) };
      }
    }
  }

  /* ============================================================
   * Markdown 图片处理:本地资源 → 博客园图床
   * ============================================================ */

  /* 常见图片扩展名 → MIME;不在表内的资源不认为能当图片上传 */
  const IMG_MIME = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
    gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
    bmp: "image/bmp", ico: "image/x-icon", avif: "image/avif",
  };

  function extMime(path) {
    const m = String(path).toLowerCase().match(/\.([a-z0-9]+)(?:$|\?|#)/);
    return m && IMG_MIME[m[1]] ? { ext: m[1], mime: IMG_MIME[m[1]] } : null;
  }

  /* 判断一个 Markdown 链接是不是「本工作空间的资源」:
     相对路径 assets/...、根路径 /assets/...、本机内核完整 URL .../assets/...
     都算;外部 http(s) 图床 / data: / 其他路径返回 null(原样保留)。 */
  function toAssetPath(url) {
    const u = String(url || "").trim();
    if (!u || /^(data:|file:|mailto:)/i.test(u)) return null;
    if (/^https?:\/\//i.test(u)) {
      try {
        const host = new URL(u).hostname;
        const localHost = host === "127.0.0.1" || host === "localhost" ||
          (typeof window !== "undefined" && host === window.location.hostname);
        if (!localHost) return null;
      } catch (e) {
        return null;
      }
    }
    const m = u.match(/\/assets\/[^?#]*|assets\/[^?#]*/);
    if (!m) return null;
    let p = m[0];
    if (!p.startsWith("/")) p = `/${p}`;
    return p;
  }

  /* 把 Markdown 里常见的 /assets/... 转成思源内核 /api/file/getFile 能认的
     工作空间相对路径 /data/assets/...。缓存 key 仍用用户看到的原路径。 */
  function assetToFilePath(assetPath) {
    if (assetPath.startsWith("/assets/")) return `/data${assetPath}`;
    if (assetPath.startsWith("assets/")) return `/data/${assetPath}`;
    return assetPath;
  }

  /* 读取本地资源字节:先按 /data/assets/... 读,读不到再试 /assets/...,
     再试一次 URL 解码后的路径(Markdown 里的链接常带 %20 这类编码)。 */
  async function readAssetBytes(assetPath) {
    const filePath = assetToFilePath(assetPath);
    let buf = await kernelBytes("/api/file/getFile", { path: filePath });
    if (!buf) {
      try {
        buf = await kernelBytes("/api/file/getFile", { path: decodeURIComponent(filePath) });
      } catch (e) {
        buf = null;
      }
    }
    if (!buf && filePath !== assetPath) {
      buf = await kernelBytes("/api/file/getFile", { path: assetPath });
      if (!buf) {
        try {
          buf = await kernelBytes("/api/file/getFile", { path: decodeURIComponent(assetPath) });
        } catch (e) {
          buf = null;
        }
      }
    }
    return buf;
  }

  /* 扫出 Markdown 里所有「本工作空间的图片链接」:
     支持 ![alt](path) 与 <img src="..."> 两种写法,同一地址只收一次。
     博客园(上传图床)与 Hexo(复制进仓库)两条链路共用这一份扫描逻辑。 */
  function collectLocalAssetUrls(md) {
    const out = [];
    const seen = new Set();
    const push = (url) => {
      const v = String(url || "").trim();
      if (!v || seen.has(v)) return;
      if (!toAssetPath(v) || !extMime(v)) return;
      seen.add(v);
      out.push(v);
    };
    const mdImgRe = /!\[([^\]]*)\]\(([^)]+)\)/g;
    let m;
    while ((m = mdImgRe.exec(md)) !== null) {
      push(m[2].trim().split(/\s+/)[0] || "");
    }
    const imgTagRe = /(<img\b[^>]*?\bsrc\s*=\s*)(["'])([^"']+)\2/gi;
    while ((m = imgTagRe.exec(md)) !== null) {
      push(m[3]);
    }
    return out;
  }

  /* 把「原地址 → 新地址」的映射应用到 Markdown 上(原地址先出现,避免互相顶掉) */
  function applyUrlMap(md, urlMap) {
    let out = md;
    urlMap.forEach((remote, original) => {
      if (remote && remote !== original) out = out.split(original).join(remote);
    });
    return out;
  }

  /* ============================================================
   * 思源行内样式 → 博客认得的写法
   *
   * 导出 Markdown 时,行内的字体颜色 / 背景色是这样出来的:
   *   <span data-type="text" style="color: var(--b3-font-color3);">文字</span>
   * 标签确实带过去了,可 var(--b3-font-color3) 是思源主题里的变量,
   * 博客那边压根没定义 → 浏览器判定这条声明无效并丢弃,
   * 看起来就跟「样式没带过去」一模一样。
   *
   * 所以发布前把 --b3-font-colorN / --b3-font-backgroundN 这一族换掉:
   *   hex   → 按思源当前主题算出具体颜色,内联进 style
   *   class → 换成 class="sy-c-3 / sy-bg-4",颜色由博客 CSS 自己接管
   * 只动 color 与 background-color 两条声明,其余样式(对齐之类)原样保留。
   * ============================================================ */

  /* 只认这两个族:思源里还可能有用到 --b3-border-color 之类的地方,不碰 */
  const SIYUAN_STYLE_VAR = /var\(\s*--b3-font-(color|background)(\d+)\s*\)/g;

  /* 浏览器算出来的颜色一律是 rgb() / rgba(),写进 Markdown 用 hex 更好读 */
  function rgbToHex(v) {
    const s = String(v || "").trim();
    if (/^#[0-9a-f]{3,8}$/i.test(s)) return s;
    const m = s.match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*(?:[,/]\s*([\d.]+%?))?\s*\)$/i);
    if (!m) return "";
    const hex2 = (n) => Math.max(0, Math.min(255, Math.round(Number(n)))).toString(16).padStart(2, "0");
    let alpha = "";
    if (m[4] != null) {
      const a = String(m[4]).endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
      if (!isNaN(a) && a < 1) alpha = hex2(a * 255);
    }
    return `#${hex2(m[1])}${hex2(m[2])}${hex2(m[3])}${alpha}`;
  }

  /* 主题变量 → 具体颜色。
     不能直接读 documentElement 的 computed style:主题里写的是
     --b3-font-color3: var(--b3-theme-on-background),取回来还是一串 var()。
     挂一个探针元素让它自己算,再读算完的 color。
     变量没定义时浏览器会退回继承值(黑),所以带一个哨兵色做 fallback:
     算出来等于哨兵,就说明这个变量在当前主题里根本不存在。
     缓存只在一次发布内有效 —— 用户中途换过主题就该重算。 */
  const _themeColorCache = {};
  const THEME_COLOR_SENTINEL = "#010203";

  function siyuanThemeColor(name) {
    if (Object.prototype.hasOwnProperty.call(_themeColorCache, name)) return _themeColorCache[name];
    let out = "";
    try {
      if (typeof document === "undefined" || !document.body) return "";
      const isBg = /background/i.test(name);
      const probe = document.createElement("span");
      probe.style.position = "absolute";
      probe.style.left = "-9999px";
      probe.style.top = "0";
      probe.style.pointerEvents = "none";
      if (isBg) probe.style.backgroundColor = `var(${name}, ${THEME_COLOR_SENTINEL})`;
      else probe.style.color = `var(${name}, ${THEME_COLOR_SENTINEL})`;
      document.body.appendChild(probe);
      const cs = window.getComputedStyle(probe);
      const got = isBg ? cs.backgroundColor : cs.color;
      probe.remove();
      const hex = rgbToHex(got);
      if (hex && hex.toLowerCase() !== THEME_COLOR_SENTINEL) out = hex;
    } catch (e) {
      out = "";
    }
    _themeColorCache[name] = out;
    return out;
  }

  function clearThemeColorCache() {
    Object.keys(_themeColorCache).forEach((k) => { delete _themeColorCache[k]; });
  }

  /* 转换入口。mode 不是 hex / class 时原样返回(保持原样那条路) */  function convertSiyuanStyles(md, mode) {
    const m = String(mode || "").trim();
    if (m !== "hex" && m !== "class") return { md: md, hexed: 0, classed: 0, unresolved: 0 };
    clearThemeColorCache();

    if (m === "hex") {
      let hexed = 0, unresolved = 0;
      /* 只在标签的 style="..." 里替换:代码块里恰好出现同样的字符串时不该被动到 */
      const out = String(md).replace(/(<[a-z][^>]*?\bstyle\s*=\s*")([^"]*)(")/gi, (whole, head, decl, tail) => {
        const next = decl.replace(SIYUAN_STYLE_VAR, (all, kind, n) => {
          const color = siyuanThemeColor(`--b3-font-${kind}${n}`);
          if (!color) { unresolved++; return all; }
          hexed++;
          return color;
        });
        return head + next + tail;
      });
      return { md: out, hexed: hexed, classed: 0, unresolved: unresolved };
    }

    /* class 模式:先把 color / background-color 抠成类名,剩下的声明留在 style 里。
       顺序不能反 —— 先处理 background-color,否则 "background-color:" 里的
       "color:" 会被后一条正则一起吃掉 */
    let classed = 0;
    const out = String(md).replace(/<span\b([^>]*)>/gi, (whole, attrs) => {
      const styleM = attrs.match(/\sstyle\s*=\s*"([^"]*)"/i);
      if (!styleM) return whole;
      const classes = [];
      let decl = styleM[1];
      decl = decl.replace(/background-color\s*:\s*var\(\s*--b3-font-background(\d+)\s*\)\s*;?/gi, (x, n) => {
        classes.push(`sy-bg-${n}`);
        return "";
      });
      decl = decl.replace(/(^|;)\s*color\s*:\s*var\(\s*--b3-font-color(\d+)\s*\)\s*;?/gi, (x, head, n) => {
        classes.push(`sy-c-${n}`);
        return head;
      });
      if (!classes.length) return whole;
      classed += classes.length;

      let next = attrs.replace(styleM[0], "");
      const rest = decl.replace(/\s*;+\s*/g, ";").replace(/^;+|;+$/g, "").trim();
      if (rest) next += ` style="${rest}"`;
      const classM = next.match(/\sclass\s*=\s*"([^"]*)"/i);
      if (classM) next = next.replace(classM[0], ` class="${classM[1]} ${classes.join(" ")}"`);
      else next += ` class="${classes.join(" ")}"`;
      return `<span${next}>`;
    });
    return { md: out, hexed: 0, classed: classed, unresolved: 0 };
  }

  /* ============================================================
   * 块级背景色 → 带 class 的 span
   *
   * 思源里给整段文字上的「块背景色 / 卡片色」是存在段落块的 IAL 上的:
   *   {: id="..." style="background-color: var(--b3-card-error-background); ..."}
   * 可是导出 Markdown 时这个 IAL 被整个丢掉 —— Markdown 没有块级样式的语法。
   * 于是博客里那一段就成了光秃秃的文字,也就是「颜色那排第一行不生效」。
   *
   * 补救分三步:
   *   1. 去 SQL 里把这个文档中带背景色的块 id 捞出来
   *   2. 逐个问内核要单块 kramdown(这个版本是带 IAL 的),
   *      去掉 IAL 行就得到「这一块自己的 Markdown 原文」
   *   3. 拿这段原文去整篇里定位,换成一个 span
   *
   * 为什么是 span 而不是 div:marked 遇到 <div> 会把里面的内容当纯 HTML,
   * 行内代码、加粗全都变回字面量;而 <span> 是行内标签,里面的 Markdown
   * 照常解析。整块的观感(独占一行、内边距、圆角)交给博客 CSS 的
   * .sy-block{display:block} 去做。
   *
   * 必须放在图片换链接之前:定位靠的是「这一块的原文」,
   * 链接一旦被换成图床地址,就和 kramdown 里的原文对不上了。
   * ============================================================ */

  /* 思源只有这四种卡片色,对应 --b3-card-<kind>-background / -color */
  const SY_BLOCK_KINDS = ["error", "warning", "info", "success"];

  /* 从 style 声明里取颜色:是 var(--x) 就按当前主题算成具体值,
     本来就是 #hex / rgb() 就原样用。取不到返回空串。 */
  function styleColorOf(style, prop) {
    const re = new RegExp(`${prop}\\s*:\\s*([^;]+)`, "i");
    const m = String(style || "").match(re);
    if (!m) return "";
    const raw = m[1].trim();
    const varM = raw.match(/^var\(\s*(--[\w-]+)\s*(?:,[^)]*)?\)$/);
    if (!varM) return raw;
    return siyuanThemeColor(varM[1]) || "";
  }

  /* mode: class → 用 sy-block-<kind> 类名,颜色交给博客 CSS;
     hex → 按当前主题算成具体色值内联进去,博客不动也能看出效果 */
  async function wrapStyledBlocks(docId, md, mode, log) {
    let rows = [];
    try {
      rows = await kernelJson("/api/query/sql", {
        stmt: `select id, type, ial from blocks where root_id = '${docId}' and type in ('p','h') and ial like '%background-color%'`,
      }) || [];
    } catch (e) {
      log(`块级背景:读块属性失败(${errText(e)}),这些段落先跳过`, "warn");
      return { md: md, wrapped: 0, skipped: 0 };
    }
    if (!Array.isArray(rows) || !rows.length) return { md: md, wrapped: 0, skipped: 0 };

    let out = md, wrapped = 0, skipped = 0;
    for (const row of rows) {
      const styleM = String(row.ial || "").match(/style="([^"]*)"/);
      if (!styleM) continue;
      const style = styleM[1];

      /* 这一块自己的 Markdown 原文。IAL 在 kramdown 里总是独立一行 */
      let blockMd = "";
      try {
        const kd = await kernelJson("/api/block/getBlockKramdown", { id: row.id });
        blockMd = String((kd && kd.kramdown) || "")
          .split("\n")
          .filter((line) => !/^\{:.*\}\s*$/.test(line))
          .join("\n")
          .trim();
      } catch (e) {
        skipped++;
        continue;
      }
      if (!blockMd || out.indexOf(blockMd) === -1) { skipped++; continue; }

      const kind = (style.match(/--b3-card-([a-z]+)-background/) || [])[1] || "";
      let open = "";
      if (mode === "class" && SY_BLOCK_KINDS.indexOf(kind) >= 0) {
        open = `<span class="sy-block sy-block-${kind}">`;
      } else {
        /* 自定义颜色 / 烘焙模式:把两条颜色声明抽出来内联。
           取 color 之前先把 background-color 那条删掉 ——
           "-color" 在 background-color 里也算一个词边界,不删会重复取到背景值 */
        const decls = [];
        const bg = styleColorOf(style, "background-color");
        const fg = styleColorOf(style.replace(/background-color\s*:[^;]+;?/gi, ""), "color");
        if (bg) decls.push(`background-color:${bg}`);
        if (fg) decls.push(`color:${fg}`);
        if (!decls.length) { skipped++; continue; }
        open = `<span class="sy-block" style="${decls.join(";")}">`;
      }
      /* 只换第一处:同一段文字在一篇里重复出现时,只处理开头那次 */
      const at = out.indexOf(blockMd);
      out = out.slice(0, at) + `${open}${blockMd}</span>` + out.slice(at + blockMd.length);
      wrapped++;
    }
    return { md: out, wrapped: wrapped, skipped: skipped };
  }

  /* 把 Markdown 里的本地图片全部上传到博客园并替换链接。
     上传结果按资源路径缓存(assetCache),同一张图重复发布不会重复上传。 */
  async function uploadDocImages(plugin, md, log) {
    const pat = plugin.data.pat;
    const cache = plugin.data.assetCache = plugin.data.assetCache || {};
    let uploaded = 0, cached = 0, failed = 0;

    const uploadOne = async (url) => {
      const assetPath = toAssetPath(url);
      if (!assetPath) return url;
      const info = extMime(assetPath);
      if (!info) return url;
      if (cache[assetPath] && cache[assetPath].url) {
        cached++;
        return cache[assetPath].url;
      }
      const bytes = await readAssetBytes(assetPath);
      if (!bytes || !bytes.byteLength) {
        failed++;
        log(`读取图片失败:${assetPath}(链接保留原样)`, "warn");
        return url;
      }
      try {
        const remote = await cnbUploadImage(plugin._metaAuth(), `image.${info.ext}`, info.mime, bytes);
        cache[assetPath] = { url: remote, at: Date.now() };
        plugin.saveDataSoon();
        uploaded++;
        log(`图片已上传:${assetPath}`, "ok");
        return remote;
      } catch (e) {
        failed++;
        log(`图片上传失败:${assetPath} —— ${errText(e)}`, "err");
        return url;
      }
    };

    /* 逐个串行上传,避免并发把内核 / 博客园打满 */
    const pending = collectLocalAssetUrls(md);
    const urlMap = new Map();
    for (const url of pending) {
      if (!urlMap.has(url)) {
        urlMap.set(url, await uploadOne(url));
      }
    }
    if (!urlMap.size) return { md, uploaded: 0, cached: 0, failed: 0 };
    return { md: applyUrlMap(md, urlMap), uploaded, cached, failed };
  }

  /* ============================================================
   * Hexo 本地发布
   *
   * 桌面端渲染进程里 require 由 Electron 注入(nodeIntegration: true),
   * 所以这里能直接拿 fs / child_process / path。移动端与浏览器访问内核
   * 都没有,所以每一步都做成「探测 → 拿不到就明确报错」,
   * 不让整块功能在插件加载期就崩掉,也不影响博客园那条通道。
   * ============================================================ */

  function nodeRequire(id) {
    try {
      if (typeof require === "function") return require(id);
    } catch (e) { /* 落到下面的 null */ }
    return null;
  }

  /* 一次拿齐 Hexo 链路需要的三个模块;任一缺失即视为当前环境不支持 */
  function hexoNodeEnv() {
    const fs = nodeRequire("fs");
    const cp = nodeRequire("child_process");
    const pathMod = nodeRequire("path");
    if (!fs || !cp || !pathMod || typeof fs.writeFileSync !== "function") return null;
    return { fs: fs, cp: cp, path: pathMod };
  }

  function hexoEnvError() {
    return new Error("当前环境用不了本地文件能力 —— 请在思源桌面端使用(浏览器访问 / 移动端无法写入博客仓库)");
  }

  function joinPath(pathMod) {
    const parts = [];
    for (let i = 1; i < arguments.length; i++) {
      const p = arguments[i];
      if (p !== undefined && p !== null && String(p) !== "") parts.push(String(p));
    }
    return pathMod.join.apply(pathMod, parts);
  }

  /* 用户填的「图片目录」→ 正文里该用的引用前缀。
     source/images/qy 在 Hexo 里对应站点根下的 /images/qy,所以默认按这个规则推导;
     用户在设置里显式填了前缀就用他填的 */
  function hexoAssetUrlOf(data) {
    const explicit = String((data && data.hexoAssetUrl) || "").trim();
    if (explicit) return `/${explicit.replace(/^\/+|\/+$/g, "")}`;
    const dir = String((data && data.hexoAssets) || "").trim().replace(/\\/g, "/") || HEXO_ASSETS_DIR;
    const rel = dir.replace(/^\/+/, "").replace(/^source\//i, "").replace(/\/+$/, "");
    return `/${rel}`;
  }

  /* YAML 纯量:看着安全的值原样输出(与现有文章一个观感),其余一律单引号包住。
     单引号是 YAML 里唯一不做转义的引号,值里本身的 ' 写成 '' 即可 */
  function yamlScalar(v) {
    const s = String(v == null ? "" : v).replace(/\r?\n/g, " ").trim();
    if (!s) return "''";
    const safe = /^[\u4e00-\u9fa5A-Za-z0-9_./]/.test(s)
      && !/[:#]\s/.test(s)
      && !/\s#/.test(s)
      && !/['"]/.test(s);
    return safe ? s : `'${s.replace(/'/g, "''")}'`;
  }

  /* cover 一律加单引号:图片地址里常带 ? & # 之类,包起来最省心 */
  function yamlQuoted(v) {
    return `'${String(v == null ? "" : v).replace(/\r?\n/g, " ").trim().replace(/'/g, "''")}'`;
  }

  /* 键名:ASCII 名字各版本 Hexo 都认,原样写(和现有文章的观感一致);
     中文 / 带空格的键不一定,统一加单引号 —— YAML 允许引号键,
     解析出来的 key 还是原样那个词 */
  function yamlKey(k) {
    return ATTR_KEY_RE.test(k) ? k : yamlQuoted(k);
  }

  function fmtYmdHms(d) {
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
      `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  /* 拼 front-matter。字段顺序与现有文章保持一致:
     title / author / tags / categories / cover / 自定义属性 / date —— 空值省略该行 */
  function buildHexoFrontMatter(o) {
    const lines = ["---", `title: ${yamlScalar(o.title)}`];
    if (o.author) lines.push(`author: ${yamlScalar(o.author)}`);

    const tags = (o.tags || []).map((t) => String(t).trim()).filter(Boolean);
    if (tags.length) {
      lines.push("tags:");
      tags.forEach((t) => lines.push(`  - ${yamlScalar(t)}`));
    } else {
      lines.push("tags: []");
    }

    const cats = (o.categories || []).map((c) => String(c).trim()).filter(Boolean);
    if (cats.length === 1) lines.push(`categories: ${yamlScalar(cats[0])}`);
    else if (cats.length > 1) {
      lines.push("categories:");
      cats.forEach((c) => lines.push(`  - ${yamlScalar(c)}`));
    }

    if (o.cover) lines.push(`cover: ${yamlQuoted(o.cover)}`);
    /* 文档里其他的自定义属性原样跟上(abbrlink / top / mathjax …),
       位置与现有文章一致:cover 之后、date 之前。
       同名的键只写一次 —— 重复键在 YAML 里是「后者覆盖前者」,
       Hexo 侧还可能直接报错,宁可在这里挡掉 */
    const seenKeys = new Set(["title", "author", "tags", "categories", "cover", "date"]);
    (o.extras || []).forEach((ex) => {
      const key = String((ex && ex.key) || "").trim().replace(/^custom-/, "").trim();
      if (!key) return;
      const low = key.toLowerCase();
      if (seenKeys.has(low)) return;
      seenKeys.add(low);
      /* 值自己写了双引号就照着加引号(想要字符串而不是数字时用,比如 swiper_index: "2");
         YAML 里单双引号等价,统一输出单引号更省事 */
      const raw = String(ex && ex.value == null ? "" : ex.value).trim();
      const forced = raw.length > 2 && /^".*"$/.test(raw);
      lines.push(`${yamlKey(key)}: ${forced ? yamlQuoted(raw.slice(1, -1)) : yamlScalar(raw)}`);
    });
    lines.push(`date: ${o.date}`);
    lines.push("---");
    return lines.join("\n");
  }

  /* 逗号分隔的分类 / 标签文本 → 数组(中英文逗号都认) */
  function splitList(raw) {
    return String(raw == null ? "" : raw)
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  /* Windows 文件名:替掉非法字符,去掉结尾的点与空格(Windows 会静默丢掉它们),
     过长时截断。中文与 emoji 保留 —— 现在的文章名本来就是中文标题 */
  function safeFileName(name) {
    let s = String(name == null ? "" : name)
      .replace(/[\\/:*?"<>|\r\n\t]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^\.+/, "")
      .replace(/[. ]+$/, "")
      .trim();
    if (!s) s = "untitled";
    return s.length > 80 ? s.slice(0, 80).trim() : s;
  }

  /* 文档的 hPath(/学习笔记/CSharp基础/文档名) → 文章子目录(学习笔记/CSharp基础)。
     最后一段是文档自身,不要;每一段都过一遍文件名清洗,免得文件夹名带非法字符 */
  function hexoFolderFromHPath(hPath) {
    const segs = String(hPath || "").split("/").filter(Boolean);
    segs.pop();
    return segs.map((s) => safeFileName(s)).filter(Boolean).join("/");
  }

  /* 本地资源路径 → 落进博客仓库后的文件名:原名(仅 ASCII 时保留)+ 短哈希。
     哈希由资源路径决定,所以同一张图每次算出来都一样 —— 重发既不重复落盘,
     也不会在仓库里堆下一串旧图 */
  function hexoAssetName(assetPath) {
    const clean = String(assetPath || "").split(/[?#]/)[0];
    const base = clean.split("/").filter(Boolean).pop() || "image.png";
    const ext = ((base.match(/\.([A-Za-z0-9]+)$/) || [null, "png"])[1] || "png").toLowerCase();
    const stem = base.replace(/\.[A-Za-z0-9]+$/, "");
    let h = 5381;
    for (let i = 0; i < clean.length; i++) h = ((h * 33) ^ clean.charCodeAt(i)) >>> 0;
    const ascii = /^[A-Za-z0-9._-]+$/.test(stem) ? stem : "";
    return `${ascii ? `${ascii}-` : "img-"}${h.toString(36)}.${ext}`;
  }

  /* 把 Markdown 里的本地图片复制进博客仓库,链接改写成站内路径。
     与博客园那条链路同一套流程:先扫链接 → 逐个落盘 → 统一替换 */
  async function copyDocImagesToRepo(plugin, md, log) {
    const env = hexoNodeEnv();
    if (!env) throw hexoEnvError();

    const root = String(plugin.data.hexoRoot || "").trim();
    const dir = String(plugin.data.hexoAssets || "").trim().replace(/\\/g, "/") || HEXO_ASSETS_DIR;
    const urlPrefix = hexoAssetUrlOf(plugin.data);
    const absDir = joinPath(env.path, root, dir);
    const pending = collectLocalAssetUrls(md);
    if (!pending.length) return { md: md, copied: 0, skipped: 0, failed: 0 };

    let copied = 0, skipped = 0, failed = 0;
    const urlMap = new Map();

    for (const url of pending) {
      const assetPath = toAssetPath(url);
      const name = hexoAssetName(assetPath);
      const target = joinPath(env.path, absDir, name);
      const rel = `${urlPrefix}/${name}`;

      /* 已经在仓库里就直接复用:同一次发布里重复引用的图不会写两遍,
         上一次发布落过盘的图也不会再写一次 */
      if (env.fs.existsSync(target)) {
        skipped++;
        urlMap.set(url, rel);
        continue;
      }
      const bytes = await readAssetBytes(assetPath);
      if (!bytes || !bytes.byteLength) {
        failed++;
        log(`读取图片失败:${assetPath}(链接保留原样)`, "warn");
        continue;
      }
      try {
        env.fs.mkdirSync(absDir, { recursive: true });
        env.fs.writeFileSync(target, Buffer.from(bytes));
        copied++;
        urlMap.set(url, rel);
        log(`图片已复制:${assetPath} → ${dir}/${name}`, "ok");
      } catch (e) {
        failed++;
        log(`复制图片失败:${assetPath} —— ${errText(e)}`, "err");
      }
    }

    return { md: applyUrlMap(md, urlMap), copied: copied, skipped: skipped, failed: failed };
  }

  /* ============================================================
   * 图床:PicGo
   *
   * 用户平时是手动把图拖进 PicGo、拿到 URL 再贴进文档的(Typora 配的也是这一套)。
   * 这里把这一步自动化:发布时把文档里的本地 assets 图交给 PicGo 上传,
   * 拿回来的地址只替换「发布出去的那一份 Markdown」—— 思源里的文档仍保持本地链接,
   * 所以在思源里照样能看图,发出去的博客用的是图床地址。
   *
   * 两条路都试:先走 PicGo 的 HTTP 服务(快、不弹任何窗口,默认 127.0.0.1:36677),
   * 连不上再退回命令行调 PicGo.exe(与 Typora 的做法一致)。
   * ============================================================ */

  /* 把思源里的本地图片落成临时文件:PicGo 只认本地路径,喂不了字节流 */
  async function stageAssetToTemp(assetPath) {
    const env = hexoNodeEnv();
    if (!env) throw hexoEnvError();
    const bytes = await readAssetBytes(assetPath);
    if (!bytes || !bytes.byteLength) throw new Error(`读不到图片:${assetPath}`);
    const osMod = nodeRequire("os");
    const dir = joinPath(env.path, (osMod && osMod.tmpdir ? osMod.tmpdir() : "."), "qy-picgo");
    env.fs.mkdirSync(dir, { recursive: true });
    /* 文件名复用 hexoAssetName(ASCII 化 + 短哈希):中文名和重名都不去打扰图床 */
    const file = joinPath(env.path, dir, hexoAssetName(assetPath));
    env.fs.writeFileSync(file, Buffer.from(bytes));
    return file;
  }

  /* PicGo 的 HTTP 服务:POST /upload {list:[路径]} → {success, result:[url]} */
  async function picgoUploadByServer(server, files) {
    const base = String(server || "").replace(/\/+$/, "") || PICGO_SERVER_DEFAULT;
    const res = await fetch(`${base}/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ list: files }),
    });
    const data = await res.json().catch(() => null);
    if (!data) throw new Error("PicGo 服务没有返回 JSON");
    if (!data.success) throw new Error(data.message || "PicGo 返回失败");
    return Array.isArray(data.result) ? data.result : [];
  }

  /* 命令行调 PicGo.exe(与 Typora 一致):从输出里挑出图片地址 */
  function picgoUploadByCli(exe, file) {
    const env = hexoNodeEnv();
    if (!env) return Promise.reject(hexoEnvError());
    return new Promise((resolve, reject) => {
      env.cp.execFile(exe, ["upload", file], { windowsHide: true, timeout: PICGO_UPLOAD_TIMEOUT }, (err, stdout, stderr) => {
        if (err) {
          reject(new Error(String(stderr || err.message || "").trim() || "调用 PicGo 失败"));
          return;
        }
        const hit = String(stdout || "").match(/https?:\/\/[^\s"']+/);
        if (!hit) {
          reject(new Error("PicGo 没有返回图片地址"));
          return;
        }
        resolve(hit[0]);
      });
    });
  }

  /* 把 Markdown 里的本地图片交给 PicGo 上传并替换链接。
     传过的图按资源路径缓存(和博客园那套一个思路),同一张图不重复占用图床 */
  async function uploadDocImagesToPicGo(plugin, md, log) {
    const env = hexoNodeEnv();
    if (!env) throw hexoEnvError();
    const pending = collectLocalAssetUrls(md);
    if (!pending.length) return { md: md, uploaded: 0, cached: 0, failed: 0 };

    const cache = plugin.data.picgoCache = plugin.data.picgoCache || {};
    const server = String(plugin.data.hexoPicgoServer || "").trim() || PICGO_SERVER_DEFAULT;
    const exe = String(plugin.data.hexoPicgoPath || "").trim();
    let uploaded = 0, cached = 0, failed = 0;
    const urlMap = new Map();

    for (const url of pending) {
      const assetPath = toAssetPath(url);
      if (cache[assetPath]) {
        cached++;
        urlMap.set(url, cache[assetPath]);
        continue;
      }
      try {
        const file = await stageAssetToTemp(assetPath);
        let remote = "";
        try {
          const list = await picgoUploadByServer(server, [file]);
          remote = (list && list[0]) || "";
        } catch (e) {
          if (!exe) throw e;
          log(`PicGo 服务没连上(${errText(e)}),改调 PicGo.exe 再试一次`, "warn");
          remote = await picgoUploadByCli(exe, file);
        }
        if (!remote) throw new Error("PicGo 没给出图片地址");
        cache[assetPath] = remote;
        plugin.saveDataSoon();
        uploaded++;
        urlMap.set(url, remote);
        log(`图片已上传:${assetPath} → ${remote}`, "ok");
      } catch (e) {
        failed++;
        log(`上传图片失败:${assetPath} —— ${errText(e)}(这张图保留原链接)`, "err");
      }
    }
    return { md: applyUrlMap(md, urlMap), uploaded: uploaded, cached: cached, failed: failed };
  }

  /* ============================================================
   * 封面图(cover):本地挑一张 → 上传 → 地址写回属性
   *
   * 正文图片是「发布时批量换链接」,封面不行 —— 它在写文章之前就得有一个
   * 确定的地址,而且只有一张。所以这一步做成发布弹窗里的一枚按钮:
   * 选图 → 立刻上传 → 把拿到的地址写进文档的 custom-cover,
   * 发布时照常由 buildHexoFrontMatter 写进 front-matter 的 cover 那一行。
   *
   * 去处跟「本地图片处理」那条设置保持一致(见 uploadCoverImage):
   *   repo    → 复制进博客仓库,写站内路径
   *   cnblogs → 博客园图床(登录着才走它)
   *   其余    → PicGo(和正文图片同一条路)
   * 用户在设置里选了「复制进仓库」,封面却偷偷跑到图床上,是会来问的。
   * ============================================================ */

  /* 系统文件框里挑的那张图 → 字节 + 文件名。
     走 FileReader 而不是 file.path:Electron 32 起 File.path 被移除了,
     只有 webUtils 能给出路径;而拿不到路径时,读字节这条路照样通 */
  function readPickedImageFile(file) {
    return new Promise((resolve, reject) => {
      if (!file) { reject(new Error("没有拿到图片")); return; }
      if (Number(file.size || 0) > 32 * 1024 * 1024) {
        reject(new Error("图片超过 32 MB,先压一下再传吧"));
        return;
      }
      const fr = new FileReader();
      fr.onload = () => {
        const buf = fr.result;
        if (!buf || !buf.byteLength) { reject(new Error("图片内容是空的")); return; }
        resolve({ bytes: buf, name: String(file.name || "cover.png") });
      };
      fr.onerror = () => reject(new Error("读取图片失败(可能已经不在原位置了)"));
      fr.readAsArrayBuffer(file);
    });
  }

  /* 外部来的字节 → 临时文件:PicGo 只吃本地路径,喂不了字节流 */
  function writeTempImageFile(bytes, name) {
    const env = hexoNodeEnv();
    if (!env) throw hexoEnvError();
    const osMod = nodeRequire("os");
    const dir = joinPath(env.path, (osMod && osMod.tmpdir ? osMod.tmpdir() : "."), "qy-picgo");
    env.fs.mkdirSync(dir, { recursive: true });
    const file = joinPath(env.path, dir, hexoAssetName(name || "cover.png"));
    env.fs.writeFileSync(file, Buffer.from(bytes));
    return file;
  }

  /* 封面图上传:按设置挑去处,返回能直接写进 front-matter 的地址 */
  async function uploadCoverImage(plugin, image, log, label) {
    const what = label || "封面图";
    const env = hexoNodeEnv();
    if (!env) throw hexoEnvError();
    const mode = String(plugin.data.hexoImageMode || "").trim() || HEXO_DEFAULTS.hexoImageMode;
    const info = extMime(image.name) || { ext: "png", mime: "image/png" };

    /* 复制进博客仓库:直接从站点里引用,不必过图床 */
    if (mode === "repo") {
      const root = String(plugin.data.hexoRoot || "").trim();
      if (!root) throw new Error(`还没填博客根目录,没法把${what}复制进仓库`);
      const dir = String(plugin.data.hexoAssets || "").trim().replace(/\\/g, "/") || HEXO_ASSETS_DIR;
      const name = hexoAssetName(image.name);
      const target = joinPath(env.path, root, dir, name);
      env.fs.mkdirSync(env.path.dirname(target), { recursive: true });
      env.fs.writeFileSync(target, Buffer.from(image.bytes));
      const url = `${hexoAssetUrlOf(plugin.data)}/${name}`;
      log(`${what}已复制进仓库:${dir}/${name}`, "ok");
      return url;
    }

    /* 博客园图床:设置里选了它、而且登录着 */
    if (mode === "cnblogs" && plugin._hasMetaAuth()) {
      const url = await cnbUploadImage(plugin._metaAuth(), `cover.${info.ext}`, info.mime, image.bytes);
      log(`${what}已上传到博客园图床`, "ok");
      return url;
    }

    /* 选了博客园图床但没登录:明确报错,别默默回落到 PicGo(用户会看不懂为什么在传图床) */
    if (mode === "cnblogs") {
      throw new Error("「本地图片处理」选的是上传到博客园图床，但博客园还没登录 —— 先登录，或把它改成别的处理方式");
    }

    /* 其余一律走 PicGo(正文图片也是这么走的):先 HTTP 服务,连不上再调 PicGo.exe */
    const file = writeTempImageFile(image.bytes, image.name);
    const server = String(plugin.data.hexoPicgoServer || "").trim() || PICGO_SERVER_DEFAULT;
    const exe = String(plugin.data.hexoPicgoPath || "").trim();
    let remote = "";
    try {
      const list = await picgoUploadByServer(server, [file]);
      remote = (list && list[0]) || "";
    } catch (e) {
      /* 没配 PicGo.exe 就没第二条路可试了 —— 这时给一句人话,
         别把 ECONNREFUSED 原样甩给用户 */
      if (!exe) {
        throw new Error(`连不上 PicGo 服务(${server})—— 先把 PicGo 打开,或在设置里填上 PicGo.exe 的路径。原始错误:${errText(e)}`);
      }
      log(`PicGo 服务没连上(${errText(e)}),改调 PicGo.exe 再试一次`, "warn");
      remote = await picgoUploadByCli(exe, file);
    }
    if (!remote) throw new Error("PicGo 没给出图片地址");
    log(`${what}已上传到图床`, "ok");
    return remote;
  }

  /* 思源的工作空间根目录 —— 插件数据就存在它下面的 data/storage/petal/<插件名>/
     (来自 conf.json 的 system.workspaceDir,思源把它挂在 window.siyuan.config 上) */
  function workspaceDir() {
    try {
      const sys = window.siyuan && window.siyuan.config && window.siyuan.config.system;
      if (sys && sys.workspaceDir) return String(sys.workspaceDir);
    } catch (e) { /* 内核没给这个字段就用不了这条路 */ }
    return "";
  }

  /* 写文本文件:目录不存在就建,已存在直接覆盖(Hexo 那套更新文章就是覆盖同名文件) */
  function writeTextFileSync(file, content) {
    const env = hexoNodeEnv();
    if (!env) throw hexoEnvError();
    env.fs.mkdirSync(env.path.dirname(file), { recursive: true });
    env.fs.writeFileSync(file, content, "utf8");
  }

  function fileExists(p) {
    const env = hexoNodeEnv();
    if (!env) return false;
    try { return env.fs.existsSync(p); } catch (e) { return false; }
  }

  /* 从一篇已经存在的 .md 里读 front-matter 的 date。
     重新发布时要拿它当「这篇文章的创建时间」—— front-matter 的 date
     是创建时间,不是更新时间,每点一次发布就刷成今天是不对的。
     只认开头那一段 --- … ---,读不到就返回空(交给调用方兜底) */
  function readFrontMatterDate(file) {
    const env = hexoNodeEnv();
    if (!env || !file) return "";
    try {
      if (!env.fs.existsSync(file)) return "";
      const st = env.fs.statSync(file);
      if (!st || st.size > 512 * 1024) return "";   /* 正常文章远小于这个数 */
      const text = String(env.fs.readFileSync(file, "utf8"));
      /* 开头可能是 BOM,也可能直接就是 --- */
      const m = text.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/);
      if (!m) return "";
      const hit = m[1].split(/\r?\n/).find((line) => /^date\s*:/.test(String(line).trim()));
      if (!hit) return "";
      return String(hit).replace(/^date\s*:/, "").trim().replace(/^['"]|['"]$/g, "").trim();
    } catch (e) {
      return "";
    }
  }

  /* 剥掉 ansi 颜色码:hexo / git 的输出带着转义序列,直接塞进日志框会变成乱码 */
  function stripAnsi(s) {
    return String(s == null ? "" : s).replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
  }

  /* 在博客根目录执行部署命令,输出逐行回调。
     Windows 控制台默认 GBK,hexo / git 的中文输出按 UTF-8 解会成乱码,
     所以先 chcp 65001 把代码页切到 UTF-8 再跑命令 */
  function runHexoDeploy(root, cmd, onLine) {
    const env = hexoNodeEnv();
    if (!env) return Promise.reject(hexoEnvError());
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = env.cp.spawn(`chcp 65001>nul && ${cmd}`, {
          cwd: root,
          shell: true,
          windowsHide: true,
        });
      } catch (e) {
        reject(e);
        return;
      }
      let settled = false;
      const finish = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(arg);
      };
      const timer = setTimeout(() => {
        try { child.kill(); } catch (e) { /* 忽略 */ }
        finish(reject, new Error(`部署超时(超过 ${Math.round(HEXO_DEPLOY_TIMEOUT / 60000)} 分钟仍未结束)`));
      }, HEXO_DEPLOY_TIMEOUT);

      const feed = (buf) => {
        const text = stripAnsi(buf.toString("utf8")).replace(/\r/g, "");
        text.split("\n").forEach((line) => {
          const t = line.replace(/\s+$/, "");
          if (t.trim()) onLine(t);
        });
      };
      if (child.stdout) child.stdout.on("data", feed);
      if (child.stderr) child.stderr.on("data", feed);
      child.on("error", (e) => finish(reject, e));
      child.on("close", (code) => finish(resolve, code == null ? 0 : code));
    });
  }

  /* 探活 PicGo 的 HTTP 服务。
     PicGo 的服务只注册了 POST /upload,压根没有 GET 心跳接口 ——
     所以早先这里打 /heartbeat,服务明明开着也只会拿到 404,
     被当成「响应异常」报出来(发布其实一点问题没有)。
     现在改用两条都不会真的触发上传的请求:
       1) OPTIONS 预检:PicGo 的 cors 中间件对任何路径都回 200,
          还会带 access-control-allow-methods: POST,GET,OPTIONS,一眼认得出是它;
       2) 兜底 GET /heartbeat:能收到任何状态码(哪怕 404)也说明端口上有服务在跑。
     顺带给 3 秒超时,免得地址填错时点「检测」一直转圈 */
  async function picgoProbeServer(server) {
    const base = String(server || "").trim().replace(/\/+$/, "") || PICGO_SERVER_DEFAULT;
    const probe = async (url, init) => {
      if (typeof AbortController === "undefined") {
        try { return await fetch(url, init); } catch (e) { return null; }
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => { try { ctrl.abort(); } catch (e) { /* 忽略 */ } }, 3000);
      try {
        return await fetch(url, Object.assign({}, init, { signal: ctrl.signal }));
      } catch (e) {
        return null;
      } finally {
        clearTimeout(timer);
      }
    };
    const pre = await probe(`${base}/upload`, { method: "OPTIONS" });
    if (pre) {
      const allow = String(pre.headers.get("access-control-allow-methods") || "");
      return { online: true, identified: !!pre.ok && /POST/i.test(allow) };
    }
    const beat = await probe(`${base}/heartbeat`, { method: "GET" });
    if (beat) return { online: true, identified: beat.status === 200 };
    return { online: false, identified: false };
  }

  /* 分类 / 合集的选择值:数字 id 存数字,标题式 key(博客园未返回 id 时用标题
     做键)原样保留字符串。之前一律 Number(),标题式 key 会变成 NaN 而丢掉选中态 */
  function taxonomyKey(value) {
    const raw = String(value == null ? "" : value).trim();
    if (!raw) return raw;
    const num = Number(raw);
    return Number.isFinite(num) ? num : raw;
  }

  /* 路径体检(设置页那个「检测」按钮):逐项给出结论,让用户一眼看出哪里没填对。
     PicGo 那条要发请求,所以这里是 async */
  async function hexoCheckEnv(data) {
    const env = hexoNodeEnv();
    if (!env) return { node: false, items: [{ ok: false, text: "当前环境读不到本地文件能力,请在思源桌面端使用" }] };
    const items = [];
    const root = String((data && data.hexoRoot) || "").trim();
    if (!root) {
      return { node: true, items: [{ ok: false, text: "还没填博客根目录" }] };
    }
    items.push(env.fs.existsSync(root)
      ? { ok: true, text: `博客根目录存在:${root}` }
      : { ok: false, text: `找不到这个目录:${root}` });
    const conf = joinPath(env.path, root, "_config.yml");
    items.push(env.fs.existsSync(conf)
      ? { ok: true, text: "找到 _config.yml,确认是 Hexo 站点根目录" }
      : { ok: false, text: "该目录下没有 _config.yml,可能不是 Hexo 站点根目录" });
    const sub = String((data && data.hexoSubdir) || "").trim().replace(/\\/g, "/") || HEXO_DEFAULTS.hexoSubdir;
    items.push(env.fs.existsSync(joinPath(env.path, root, sub))
      ? { ok: true, text: `文章目录存在:${sub}` }
      : { ok: true, text: `文章目录还不存在(${sub}),首次发布会自动创建` });
    const cmd = String((data && data.hexoDeployCmd) || "").trim();
    if (cmd) {
      const isFile = /\.(bat|cmd|ps1|sh)$/i.test(cmd);
      items.push(isFile && !env.fs.existsSync(joinPath(env.path, root, cmd))
        ? { ok: false, text: `根目录下找不到部署脚本:${cmd}` }
        : { ok: true, text: `部署命令:${cmd}` });
    } else {
      items.push({ ok: false, text: "还没填部署命令(不想自动部署可以留空)" });
    }
    /* 图片走 PicGo 时顺手验一下它的服务在不在 —— 这是最容易漏配的一环 */
    if (String((data && data.hexoImageMode) || "") === "picgo") {
      const server = String((data && data.hexoPicgoServer) || "").trim() || PICGO_SERVER_DEFAULT;
      const exe = String((data && data.hexoPicgoPath) || "").trim();
      const probe = await picgoProbeServer(server);
      if (probe.online) {
        items.push({
          ok: true,
          text: probe.identified
            ? `PicGo 服务可用:${server}`
            : `端口 ${server} 上有服务在应答,确认下地址没填错即可`,
        });
      } else {
        items.push({
          ok: !!exe,
          text: exe
            ? `PicGo 服务连不上(${server}),但配了 PicGo.exe —— 发布会退回命令行上传`
            : `PicGo 服务连不上(${server})—— 打开 PicGo,在「PicGo设置 → 设置 Server」里开启服务;或者填上 PicGo.exe 的路径`,
        });
      }
    }
    return { node: true, items: items };
  }

  /* ============================================================
   * 博客数据（Hexo source/_data 下的 YAML）
   *
   * 目标：以「导入现有 yml」为前提做可视化编辑 —— 不是凭空新建一份数据，
   * 而是把这几个文件当成站点数据的真源，改完原样写回去。
   *
   * 为什么不用现成的 YAML 库：
   *   1. 插件只有 index.js 一个文件，引不了外部依赖；
   *   2. 更要紧的是**注释**。habit.yml 前 18 行、link.yml 前 16 行全是中文说明，
   *      lumina.yml 里每个键上还压着一行注释。整份重新序列化一定会把它们冲掉，
   *      而这几份文件的注释就是文档本身 —— 掉了以后没人知道字段怎么填。
   *
   * 所以这里只做「半结构化」解析：解析出节点树，同时记下每个标量在原文里的
   * 行号与列区间。保存时只替换真正改过的那个区间，其余字节原样不动 ——
   * 注释、空行、缩进、流式写法（health.yml 的 records 用的是 ``- { ... }``）
   * 全部保留。代价是不支持多行块标量（| >）的原位编辑，那里标成只读。
   *
   * 支持的子集（够覆盖这四份文件，也够覆盖一般 Hexo _data）：
   *   块映射 / 块序列 / 单行流式映射与序列 / 单双引号 / 行尾注释 / BOM / CRLF
   * ============================================================ */

  const YML_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const YML_DATETIME_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/;

  /* 中文标签：以「这几份文件里真实出现的键」为准，没收录的按原键名显示 */
  const YML_LABELS = {
    name: "名称", type: "类型", start: "开始日期", end: "结束日期",
    note: "备注", sidebar: "显示在侧栏", goal: "目标天数",
    goal_weight: "目标体重", goal_fat: "目标体脂", records: "记录",
    date: "日期", weight: "体重", fat: "体脂",
    class_name: "分组名", class_desc: "分组简介", link_list: "友链",
    link: "站点地址", avatar: "头像", descr: "简介",
    columns: "列表布局", pageSize: "每页条数", showDateGroup: "显示日期分组",
    showSidebar: "侧栏常显", nickname: "昵称", signature: "签名",
    notes: "碎碎念", content: "内容", tags: "标签", location: "地点",
    images: "图片", pinned: "置顶",
  };
  const YML_UNITS = { goal_weight: "kg", goal_fat: "%", weight: "kg", fat: "%", goal: "天" };
  /* 这些键的值通常很长（地址 / 图片），挤在半行里会被截掉后半截 */
  const YML_WIDE_KEYS = { avatar: 1, images: 1, link: 1, url: 1, cover: 1 };
  /* 这些键一律上多行输入框（正文 / 备注这类会被写长） */
  const YML_TEXT_KEYS = { note: 1, content: 1, descr: 1, class_desc: 1, signature: 1 };
  /* 这一版只接管 lumina.yml（碎碎念那一页）。其他 _data 文件先不进来 ——
     扫描、导入、渲染都按这张白名单走，少一份文件就少一堆需要照顾的结构。 */
  const YML_ONLY_FILE = "lumina.yml";

  /* 碎碎念一条能有哪几个字段。date / content 必填，其余都是「有就写、没有就不写」：
     location 有值才会在页面上显示那枚定位图标，images 有值才有图墙。
     顺序就是卡片里的显示顺序；list: true 表示这一项是字符串列表。 */
  const YML_NOTE_FIELDS = [
    { key: "date", label: "日期", required: true },
    { key: "content", label: "内容", required: true },
    { key: "location", label: "地点" },
    { key: "tags", label: "标签", list: true },
    { key: "images", label: "图片", list: true },
    { key: "pinned", label: "置顶" },
  ];

  /* 枚举键：走分段胶囊，值仍是原来那个字符串 / 数字 */
  const YML_ENUMS = {
    type: [["challenge", "打卡计划"], ["habit", "习惯养成"]],
    columns: [["1", "单栏"], ["2", "双栏"], ["3", "三栏"], ["4", "朋友圈"]],
  };

  function ymlQuote(s) {
    return "'" + String(s == null ? "" : s).replace(/\r?\n/g, " ").replace(/'/g, "''") + "'";
  }

  function ymlUnquote(s) {
    const t = String(s == null ? "" : s).trim();
    if (t.length >= 2 && t[0] === "'" && t[t.length - 1] === "'") return t.slice(1, -1).replace(/''/g, "'");
    if (t.length >= 2 && t[0] === '"' && t[t.length - 1] === '"') {
      try { return JSON.parse(t); } catch (e) { return t.slice(1, -1); }
    }
    return t;
  }

  function ymlCoerce(text) {
    const t = String(text == null ? "" : text).trim();
    if (!t) return null;
    if (/^(true|yes|on)$/i.test(t)) return true;
    if (/^(false|no|off)$/i.test(t)) return false;
    if (/^(null|~)$/i.test(t)) return null;
    if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
    return t;
  }

  function ymlSplit(text) {
    const raw = String(text == null ? "" : text);
    const bom = raw.charCodeAt(0) === 0xfeff ? "\ufeff" : "";
    const body = bom ? raw.slice(1) : raw;
    const eol = /\r\n/.test(body) ? "\r\n" : "\n";
    const trailing = body.endsWith(eol);
    const lines = body.split(/\r?\n/);
    if (trailing) lines.pop();
    return { bom: bom, eol: eol, trailing: trailing, lines: lines };
  }

  /* 解析成节点树。scalar 节点带 line / col / endCol —— 保存时靠这个区间原位替换 */
  function ymlParse(text) {
    const parts = ymlSplit(text);
    const L = parts.lines;
    const ctx = { L: L, i: 0, last: 0 };

    const ind = (l) => { let n = 0; while (n < l.length && l[n] === " ") n++; return n; };
    const isSkip = (l) => !l.trim() || /^\s*#/.test(l);
    const isSeqLine = (l) => /^-(\s|$)/.test(l.replace(/^ +/, ""));

    function keySplit(line, from) {
      let q = "";
      for (let i = from; i < line.length; i++) {
        const c = line[i];
        if (q) {
          if (q === '"' && c === "\\") { i++; continue; }
          if (c === q) {
            if (q === "'" && line[i + 1] === "'") { i++; continue; }
            q = "";
          }
          continue;
        }
        if (c === "'" || c === '"') { q = c; continue; }
        if (c === "#" && (i === from || /\s/.test(line[i - 1]))) return null;
        if (c === ":") {
          const nx = line[i + 1];
          if (nx === undefined || nx === " " || nx === "\t") {
            return { key: ymlUnquote(line.slice(from, i)), colon: i };
          }
        }
      }
      return null;
    }

    function skip() { while (ctx.i < L.length && isSkip(L[ctx.i])) ctx.i++; }

    function quotedEnd(text, from) {
      const q = text[from];
      for (let i = from + 1; i < text.length; i++) {
        if (q === '"' && text[i] === "\\") { i++; continue; }
        if (text[i] === q) {
          if (q === "'" && text[i + 1] === "'") { i++; continue; }
          return i + 1;
        }
      }
      return text.length;
    }

    function scalarNode(rawText, line, col, quote) {
      let t = rawText;
      if (!quote) {
        const m = /(^|[ \t])#/.exec(t);
        if (m) t = t.slice(0, m.index + (m[1] ? 1 : 0));
      }
      const val = quote ? ymlUnquote(t) : ymlCoerce(t);
      const keep = t.replace(/\s+$/, "");
      return {
        kind: "scalar", value: val, quote: quote || "", raw: keep,
        line: line, col: col, endCol: col + keep.length, typed: typeof val,
      };
    }

    function valueAt(text, line, col) {
      const t = text.replace(/^\s+/, "");
      const start = col + (text.length - t.length);
      if (!t) return { kind: "null", line: line };
      if (t[0] === "'" || t[0] === '"') {
        const end = quotedEnd(t, 0);
        return scalarNode(t.slice(0, end), line, start, t[0]);
      }
      if (t[0] === "{") return flowMap(t, line, start);
      if (t[0] === "[") return flowSeq(t, line, start);
      return scalarNode(t, line, start, "");
    }

    /* 单行流式映射 { a: 1, b: "x" } */
    function flowMap(text, line, start) {
      const node = { kind: "map", flow: true, entries: [], line: line, endLine: line };
      const n = text.length;
      let i = 1;
      while (i < n) {
        while (i < n && /[\s,]/.test(text[i])) i++;
        if (i >= n || text[i] === "}") break;
        let key;
        if (text[i] === "'" || text[i] === '"') {
          const e = quotedEnd(text, i);
          key = ymlUnquote(text.slice(i, e));
          i = e;
          while (i < n && text[i] !== ":") i++;
        } else {
          const ks = i;
          while (i < n && text[i] !== ":" && text[i] !== "}") i++;
          key = ymlUnquote(text.slice(ks, i));
        }
        if (text[i] === ":") i++;
        while (i < n && text[i] === " ") i++;
        let vNode;
        if (i < n && (text[i] === "'" || text[i] === '"')) {
          const e = quotedEnd(text, i);
          vNode = scalarNode(text.slice(i, e), line, start + i, text[i]);
          i = e;
        } else {
          const vs = i;
          let depth = 0;
          while (i < n) {
            const c = text[i];
            if (c === "{" || c === "[") depth++;
            else if (c === "}" || c === "]") { if (depth === 0) break; depth--; }
            else if (c === "," && depth === 0) break;
            i++;
          }
          const chunk = text.slice(vs, i);
          if (/^[\[{]/.test(chunk.trim())) {
            /* 嵌套流式结构：看得懂但不给原位改，标只读 */
            vNode = {
              kind: "scalar", value: ymlUnquote(chunk), raw: chunk, quote: "",
              line: line, col: start + vs, endCol: start + vs + chunk.replace(/\s+$/, "").length,
              readonly: true,
            };
          } else {
            vNode = scalarNode(chunk, line, start + vs, "");
          }
        }
        node.entries.push({ key: key, keyLine: line, value: vNode });
      }
      return node;
    }

    function flowSeq(text, line, start) {
      const node = { kind: "seq", flow: true, items: [], line: line, endLine: line };
      const n = text.length;
      let i = 1;
      while (i < n) {
        while (i < n && /[\s,]/.test(text[i])) i++;
        if (i >= n || text[i] === "]") break;
        if (text[i] === "{") {
          let depth = 0, j = i;
          for (; j < n; j++) {
            if (text[j] === "{") depth++;
            else if (text[j] === "}") { depth--; if (!depth) { j++; break; } }
          }
          node.items.push({ node: flowMap(text.slice(i, j), line, start + i), line: line, endLine: line });
          i = j;
          continue;
        }
        if (text[i] === "'" || text[i] === '"') {
          const e = quotedEnd(text, i);
          node.items.push({ node: scalarNode(text.slice(i, e), line, start + i, text[i]), line: line, endLine: line });
          i = e;
          continue;
        }
        const vs = i;
        while (i < n && text[i] !== "," && text[i] !== "]") i++;
        node.items.push({ node: scalarNode(text.slice(vs, i), line, start + vs, ""), line: line, endLine: line });
      }
      return node;
    }

    /* 块映射。firstLine / firstCol 用于「- key: v」这种 dash 后面紧跟第一条的写法 */
    function parseMap(indent, firstLine, firstCol) {
      const node = { kind: "map", entries: [], line: firstLine == null ? ctx.i : firstLine, indent: indent, endLine: null };
      let inline = firstLine != null;
      while (true) {
        let line, lineNo, col;
        if (inline) { line = L[firstLine]; lineNo = firstLine; col = firstCol; inline = false; }
        else {
          skip();
          if (ctx.i >= L.length) break;
          line = L[ctx.i]; lineNo = ctx.i;
          const cur = ind(line);
          if (cur < indent) break;
          if (cur > indent) { ctx.i++; continue; }
          if (isSeqLine(line)) break;
          col = cur;
        }
        const kv = keySplit(line, col);
        if (!kv) break;
        const after = line.slice(kv.colon + 1);
        const valText = after.trim();
        let valueNode;
        if (!valText) {
          ctx.i = lineNo + 1;
          ctx.last = lineNo;
          const nested = parseBlock(indent + 1);
          valueNode = nested || { kind: "null", line: lineNo };
        } else if (valText[0] === "|" || valText[0] === ">") {
          /* 多行块标量：整段吃掉，只读（原位替换做不了，也不该悄悄改成单行） */
          const body = [];
          let j = lineNo + 1;
          while (j < L.length && (isSkip(L[j]) || ind(L[j]) > indent)) {
            body.push(L[j].trim() ? L[j].slice(ind(L[j])) : "");
            j++;
          }
          valueNode = {
            kind: "scalar", value: body.join("\n"), raw: valText, quote: "",
            line: lineNo, col: kv.colon + 2, endCol: line.length, multi: true, readonly: true,
          };
          ctx.i = j;
          ctx.last = Math.max(ctx.last, j - 1);
        } else {
          const off = kv.colon + 1 + (after.length - after.replace(/^[ \t]+/, "").length);
          valueNode = valueAt(line.slice(off), lineNo, off);
          ctx.i = lineNo + 1;
          ctx.last = lineNo;
        }
        node.entries.push({ key: kv.key, keyLine: lineNo, value: valueNode });
        node.endLine = valueNode && valueNode.endLine != null
          ? valueNode.endLine : Math.max(node.endLine == null ? lineNo : node.endLine, lineNo);
      }
      if (node.endLine == null) node.endLine = node.line;
      return node;
    }

    function parseSeq(indent) {
      const node = { kind: "seq", items: [], line: ctx.i, indent: indent, endLine: null };
      while (true) {
        skip();
        if (ctx.i >= L.length) break;
        const line = L[ctx.i];
        const cur = ind(line);
        if (cur < indent) break;
        if (cur > indent) { ctx.i++; continue; }
        if (!isSeqLine(line)) break;
        const itemLine = ctx.i;
        let col = cur + 1;
        while (col < line.length && (line[col] === " " || line[col] === "\t")) col++;
        const rest = line.slice(col);
        let valueNode;
        if (!rest.trim()) {
          ctx.last = itemLine;
          ctx.i = itemLine + 1;
          valueNode = parseBlock(indent + 1) || { kind: "null", line: itemLine };
        } else if (/^[\[{]/.test(rest)) {
          /* "- { a: 1 }"：先走流式，别让括号里的冒号被当成分隔符 */
          valueNode = valueAt(rest, itemLine, col);
          ctx.i = itemLine + 1;
          ctx.last = itemLine;
        } else if (keySplit(line, col)) {
          valueNode = parseMap(col, itemLine, col);
        } else {
          valueNode = valueAt(rest, itemLine, col);
          ctx.i = itemLine + 1;
          ctx.last = itemLine;
        }
        const endLine = Math.max(itemLine, valueNode && valueNode.endLine != null ? valueNode.endLine : ctx.last);
        node.items.push({ node: valueNode, line: itemLine, endLine: endLine });
        node.endLine = endLine;
      }
      if (node.endLine == null) node.endLine = node.line;
      return node;
    }

    function parseBlock(indentMin) {
      skip();
      if (ctx.i >= L.length) return null;
      const line = L[ctx.i];
      const cur = ind(line);
      if (cur < indentMin) return null;
      if (isSeqLine(line)) return parseSeq(cur);
      if (keySplit(line, cur)) return parseMap(cur);
      const node = scalarNode(line.slice(cur), ctx.i, cur, "");
      node.readonly = true;
      ctx.i++;
      ctx.last = ctx.i - 1;
      return node;
    }

    let root = null;
    try {
      root = parseBlock(0);
    } catch (e) {
      return { ok: false, error: errText(e), parts: parts, lines: L };
    }
    return { ok: true, root: root, parts: parts, lines: L };
  }

  /* 单个标量化成 YAML 文本：沿用原来的引号风格，该加引号的补上 */
  function ymlScalarText(v, node) {
    if (v === null || v === undefined) return "";
    if (typeof v === "boolean") return v ? "true" : "false";
    if (typeof v === "number") return Number.isFinite(v) ? String(v) : "''";
    const s = String(v).replace(/\r?\n/g, " ");
    const q = (node && node.quote) || "";
    const mustQuote = !s
      || /^[\s#\-?:,\[\]{}&*!|>'"%@`]/.test(s)
      || /[:#]\s/.test(s)
      || /\s$/.test(s)
      || /^(true|false|null|yes|no|on|off|~)$/i.test(s)
      || /^-?\d+(\.\d+)?$/.test(s);
    if (q === '"' && !/[\\"]/.test(s)) return '"' + s + '"';
    if (q === "'" || q === '"' || mustQuote) return ymlQuote(s);
    return s;
  }

  /* 写回：先按行原位替换标量，再倒序做整块删除 / 插入，保证行号不串 */
  function ymlWrite(text, ops) {
    const parts = ymlSplit(text);
    const L = parts.lines.slice();
    ops = ops || {};

    const byLine = {};
    (ops.scalars || []).forEach((it) => {
      const node = it.node;
      if (!node || node.kind !== "scalar" || node.readonly || node.multi) return;
      if (node.line == null || node.col == null || node.endCol == null) return;
      const raw = ymlScalarText(it.value, node);
      if (raw === String(L[node.line]).slice(node.col, node.endCol)) return;
      (byLine[node.line] = byLine[node.line] || []).push({ from: node.col, to: node.endCol, raw: raw });
    });
    Object.keys(byLine).forEach((k) => {
      const row = byLine[k].sort((a, b) => b.from - a.from);
      let s = L[Number(k)];
      row.forEach((p) => { s = s.slice(0, p.from) + p.raw + s.slice(p.to); });
      L[Number(k)] = s;
    });

    (ops.delItems || []).slice().sort((a, b) => b.line - a.line).forEach((d) => {
      const from = Math.max(0, d.line);
      let to = Math.min(L.length - 1, d.endLine == null ? d.line : d.endLine);
      /* exact：只删这几行。默认会顺带吃掉后面那条空行（删整条碎碎念时正需要），
         但「删一个字段」时不行 —— 那会把下一条的空行也啃掉 */
      if (!d.exact && to + 1 < L.length && !L[to + 1].trim()) to++;
      L.splice(from, to - from + 1);
    });

    (ops.addLines || []).slice().sort((a, b) => b.at - a.at).forEach((a) => {
      const at = Math.max(0, Math.min(L.length, a.at));
      L.splice(at, 0, ...(a.lines || []));
    });

    return parts.bom + L.join(parts.eol) + (parts.trailing ? parts.eol : "");
  }

  function ymlWalkScalars(node, fn) {
    if (!node) return;
    if (node.kind === "scalar") { fn(node); return; }
    if (node.kind === "seq") node.items.forEach((it) => ymlWalkScalars(it.node, fn));
    if (node.kind === "map") node.entries.forEach((e) => ymlWalkScalars(e.value, fn));
  }

  /* 节点 → 控件类型 */
  function ymlKindOf(key, node) {
    if (!node) return "text";
    if (node.kind === "seq") return "seq";
    if (node.kind === "map") return "map";
    if (node.readonly) return "readonly";
    const v = node.value;
    if (typeof v === "boolean") return "bool";
    if (typeof v === "number") return "num";
    const s = v == null ? "" : String(v);
    if (YML_DATETIME_RE.test(s)) return "datetime";
    if (YML_DATE_RE.test(s)) return "date";
    if (YML_TEXT_KEYS[key] || s.length > 34) return "textarea";
    return "text";
  }

    /* ---------- 表单渲染 ----------
     生成 HTML，事件统一交给 Dock 根节点上的委托处理。
     每个控件挂一个节点 id（n1/d1/s1），改动时按 id 回查节点 ——
     比在 DOM 里记路径稳，重排渲染也不会错位。 */

  function ymlRegNode(reg, node) { const id = "n" + (++reg.n); reg.nodes.set(id, node); return id; }
  function ymlRegItem(reg, item) { const id = "d" + (++reg.d); reg.items.set(id, item); return id; }
  function ymlRegSeq(reg, seq, meta) {
    const id = "s" + (++reg.s);
    reg.seqs.set(id, seq);
    if (reg.seqMeta && meta) reg.seqMeta.set(id, meta);
    return id;
  }

  function ymlControlHtml(key, node, reg) {
    const nid = ymlRegNode(reg, node);
    const kind = ymlKindOf(key, node);
    const val = node.value == null ? "" : String(node.value);
    const en = YML_ENUMS[key];
    if (kind !== "readonly" && en) {
      const cur = val;
      return `<div class="LightgardenSeg" role="radiogroup">${en.map((o) => `
        <label class="LightgardenSeg__item${String(o[0]) === cur ? " LightgardenSeg__item--on" : ""}">
          <input type="radio" name="yml-${nid}" value="${escHtml(o[0])}" data-role="yml-scalar" data-nid="${nid}" data-kind="enum"${String(o[0]) === cur ? " checked" : ""}>${escHtml(o[1])}
        </label>`).join("")}</div>`;
    }
    if (kind === "readonly") return `<div class="LightgardenYml__ro">${escHtml(val)}</div>`;
    if (kind === "bool") {
      return `<label class="LightgardenSwitch"><input type="checkbox" data-role="yml-scalar" data-nid="${nid}" data-kind="bool"${node.value ? " checked" : ""}><span class="LightgardenSwitch__slider"></span></label>`;
    }
    if (kind === "num") {
      return `<input type="number" step="any" inputmode="decimal" class="LightgardenInput" data-role="yml-scalar" data-nid="${nid}" data-kind="num" value="${escHtml(val)}">`;
    }
    if (kind === "date") {
      return `<input type="date" class="LightgardenInput" data-role="yml-scalar" data-nid="${nid}" data-kind="date" value="${escHtml(val.slice(0, 10))}">`;
    }
    if (kind === "datetime") {
      return `<input type="datetime-local" class="LightgardenInput" data-role="yml-scalar" data-nid="${nid}" data-kind="datetime" value="${escHtml(val.replace(" ", "T").slice(0, 16))}">`;
    }
    if (kind === "textarea") {
      return `<textarea class="LightgardenTextarea" rows="3" data-role="yml-scalar" data-nid="${nid}" data-kind="text">${escHtml(val)}</textarea>`;
    }
    return `<input type="text" class="LightgardenInput" data-role="yml-scalar" data-nid="${nid}" data-kind="text" value="${escHtml(val)}" spellcheck="false">`;
  }

    /* ---------- 碎碎念（lumina.yml 的 notes）----------
     版式照博客 /lumina/ 那一页：一条一张平铺卡，日期小字在上、正文在下、
     图片铺成缩略图；点右上角「···」出思源原生菜单，置顶 / 编辑 / 删都在里面。
     输入区做成轻语那种「写一句 → 回车式发送」，比先点新增再填两遍省事。 */

    /* 缩略图。远程图在桌面端能直接加载（思源 webSecurity=false），
     加载失败就把外层加个类，退成一块带「图裂」提示的占位，不留破图 */
  function ymlThumbHtml(url, extra) {
    const u = String(url == null ? "" : url).trim();
    if (!u) return "";
    const cls = `LightgardenYml__thumb${extra ? ` ${extra}` : ""}`;
    const img = `<img src="${escHtml(u)}" alt="" loading="lazy"
        onerror="this.parentNode.classList.add('LightgardenYml__thumb--bad')">`;
    /* 本地刚选的图是 blob: 地址,点开没有意义,就当普通缩略图 */
    if (u.indexOf("blob:") === 0) return `<span class="${cls}" title="本地图片">${img}</span>`;
    return `<a class="${cls}" href="${escHtml(u)}" target="_blank" rel="noopener" title="${escHtml(u)}">${img}</a>`;
  }

  /* 「2026-11-13 09:49」↔ datetime-local 的「2026-11-13T09:49」 */
  function ymlToInputValue(s) {
    const t = String(s == null ? "" : s).trim();
    const m = t.match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/);
    if (!m) return "";
    return m[2] ? `${m[1]}T${m[2]}` : `${m[1]}T00:00`;
  }

  /* 列表按时间倒序画（置顶的始终在最前）—— 改了时间就会自动挪到对应位置 */
  function ymlTimeOf(node) {
    const s = String(ymlScalarOf(node, "date") || "");
    const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/);
    if (!m) return 0;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0));
  }

  function ymlEntryOf(node, key) {
    if (!node || node.kind !== "map" || !node.entries) return null;
    return node.entries.find((e) => e.key === key) || null;
  }

  function ymlScalarOf(node, key) {
    const e = ymlEntryOf(node, key);
    if (!e || !e.value || e.value.kind !== "scalar") return "";
    return e.value.value == null ? "" : e.value.value;
  }

  function ymlListOf(node, key) {
    const e = ymlEntryOf(node, key);
    if (!e || !e.value || e.value.kind !== "seq") return [];
    return (e.value.items || [])
      .map((it) => String(it.node && it.node.value == null ? "" : it.node.value))
      .filter(Boolean);
  }

  /* 编辑态里那几个字段（复用通用控件生成） */
  function ymlNoteFieldHtml(def, entry, reg) {
    const node = entry.value;
    const kind = ymlKindOf(def.key, node);
    const ctrl = ymlControlHtml(def.key, node, reg);
    if (kind === "bool") {
      return `<div class="LightgardenYml__field LightgardenYml__field--bool">
        <span class="LightgardenYml__label">${escHtml(def.label)}</span>${ctrl}</div>`;
    }
    const wide = kind === "textarea" || kind === "datetime" || kind === "date" || def.list;
    return `<div class="LightgardenYml__field${wide ? " LightgardenYml__field--wide" : ""}">
      <span class="LightgardenYml__label">${escHtml(def.label)}</span>${ctrl}</div>`;
  }

  function ymlNoteListHtml(def, entry, reg) {
    const seqNode = entry.value;
    const sid = ymlRegSeq(reg, seqNode, { key: def.key, keyLine: entry.keyLine });
    const items = seqNode.items || [];
    const rows = items.map((it) => `<div class="LightgardenYml__scalarRow">
        ${ymlControlHtml("", it.node, reg)}
        <button type="button" class="LightgardenYml__icon" data-role="yml-del" data-did="${ymlRegItem(reg, it)}" title="删掉这一条">${lgIcon("iconTrashcan")}</button>
      </div>`).join("");
    return `<div class="LightgardenYml__sub">
      <div class="LightgardenYml__subHead">
        <span class="LightgardenYml__subName">${escHtml(def.label)}<b>${items.length}</b></span>
        <span class="LightgardenYml__subActs">
          <button type="button" class="LightgardenYml__miniBtn" data-role="yml-add" data-sid="${sid}" title="加一条">${lgIcon("iconAdd")}添加</button>
        </span>
      </div>
      ${rows || `<div class="LightgardenYml__subHint">还没有内容</div>`}
    </div>`;
  }

  /* 一条碎碎念：阅读态（平铺卡）/ 编辑态（表单） */
  function ymlNoteCardHtml(item, reg, opts) {
    const node = item.node;
    const map = node && node.kind === "map" ? node : null;
    const did = ymlRegItem(reg, item);
    const draft = item.line == null;   /* 刚加的、还没写进 yml */
    const editing = !!(opts && opts.editingItem && map && opts.editingItem === map);

    if (editing) {
      const fields = [];
      YML_NOTE_FIELDS.forEach((def) => {
        const e = ymlEntryOf(map, def.key);
        if (!e) return;
        if (e.value && e.value.kind === "scalar") fields.push(ymlNoteFieldHtml(def, e, reg));
      });
      const lists = YML_NOTE_FIELDS.filter((d) => d.list)
        .map((def) => (ymlEntryOf(map, def.key) ? ymlNoteListHtml(def, ymlEntryOf(map, def.key), reg) : ""))
        .join("");
      return `<div class="LightgardenYml__note LightgardenYml__note--editing" data-did="${did}">
        <div class="LightgardenYml__noteHead">
          <span class="LightgardenYml__noteDate">编辑中</span>
          ${draft ? `<span class="LightgardenYml__noteDraft">未发布</span>` : ""}
          <button type="button" class="LightgardenYml__doneBtn" data-role="yml-edit-done">完成</button>
        </div>
        <div class="LightgardenYml__grid">${fields.join("")}</div>
        ${lists}
      </div>`;
    }

    const dateTxt = String(ymlScalarOf(map, "date") || "");
    const contentTxt = String(ymlScalarOf(map, "content") || "");
    const locTxt = String(ymlScalarOf(map, "location") || "");
    const tags = ymlListOf(map, "tags");
    const images = ymlListOf(map, "images");
    const pinned = !!ymlScalarOf(map, "pinned");

    return `<div class="LightgardenYml__note" data-did="${did}">
      <div class="LightgardenYml__noteHead">
        <span class="LightgardenYml__noteDate">${escHtml(dateTxt || "未填日期")}</span>
        ${locTxt ? `<span class="LightgardenYml__noteLoc">${escHtml(locTxt)}</span>` : ""}
        ${pinned ? `<span class="LightgardenYml__pin">置顶</span>` : ""}
        ${draft ? `<span class="LightgardenYml__noteDraft">未发布</span>` : ""}
        <button type="button" class="LightgardenYml__noteMenu" data-role="yml-note-menu" data-did="${did}" title="更多"><span class="LightgardenYml__dots">⋯</span></button>
      </div>
      ${contentTxt ? `<div class="LightgardenYml__noteText">${escHtml(contentTxt)}</div>` : ""}
      ${images.length ? `<div class="LightgardenYml__thumbs">${images.map((u) => ymlThumbHtml(u)).join("")}</div>` : ""}
      ${tags.length ? `<div class="LightgardenYml__noteTags">${tags.map((t) => `<span class="LightgardenYml__tag">#${escHtml(t)}</span>`).join("")}</div>` : ""}
    </div>`;
  }

  function ymlNotesBlockHtml(seq, reg, path, opts) {
    const items = (seq.items || []).slice().sort((a, b) => {
      const pa = ymlScalarOf(a.node, "pinned") ? 1 : 0;
      const pb = ymlScalarOf(b.node, "pinned") ? 1 : 0;
      if (pa !== pb) return pb - pa;
      return ymlTimeOf(b.node) - ymlTimeOf(a.node);
    });
    const cards = items.map((it) => ymlNoteCardHtml(it, reg, opts)).join("");
    return `<div class="LightgardenYml__notes" data-seqname="${escHtml(path)}">
      <div class="LightgardenYml__notesHead">碎碎念<b>${items.length}</b></div>
      ${cards
        ? `<div class="LightgardenYml__list">${cards}</div>`
        : `<div class="LightgardenYml__subHint">还没有碎碎念 —— 上面写一句，点右边那个箭头就加上了</div>`}
    </div>`;
  }

  /* 输入区：轻语那种「写一句 → 发送」 */
  function ymlComposerHtml(compose) {
    const imgs = (compose && compose.images) || [];
    const tags = (compose && compose.tags) || [];
    const locChip = (compose && compose.location) ? `<span class="LightgardenYml__tag LightgardenYml__tag--closable">${lgIcon("iconGlobe")}${escHtml(compose.location)}
        <button type="button" class="LightgardenYml__mediaX" data-role="yml-compose-unloc" title="去掉地点">${lgIcon("iconClose")}</button>
      </span>` : "";
    const media = imgs.map((it) => `<span class="LightgardenYml__mediaItem">
        ${ymlThumbHtml(it && it.url ? it.url : it, "LightgardenYml__thumb--sm")}
        <button type="button" class="LightgardenYml__mediaX" data-role="yml-compose-drop" data-url="${escHtml(it && it.url ? it.url : it)}" title="移除这张图">${lgIcon("iconClose")}</button>
      </span>`).join("")
      + tags.map((t) => `<span class="LightgardenYml__tag LightgardenYml__tag--closable">#${escHtml(t)}
          <button type="button" class="LightgardenYml__mediaX" data-role="yml-compose-untag" data-tag="${escHtml(t)}" title="移除这个标签">${lgIcon("iconClose")}</button>
        </span>`).join("")
      + locChip;

    return `<div class="LightgardenYml__composer">
      <textarea class="LightgardenYml__composeText" data-role="yml-compose-text" rows="3"
        placeholder="现在的想法是 …">${escHtml((compose && compose.text) || "")}</textarea>
      <div class="LightgardenYml__composeMedia" data-role="yml-compose-media">${media ? `${media}
        <button type="button" class="LightgardenYml__mediaAdd" data-role="yml-compose-img" title="添加本地图片">${lgIcon("iconAdd")}</button>` : ""}</div>
      <div class="LightgardenYml__composeRow" data-role="yml-compose-row"></div>
      <div class="LightgardenYml__composeBar">
        <button type="button" class="LightgardenYml__composeBtn" data-role="yml-compose-tag" title="标签">${lgIcon("iconTag")}</button>
        <button type="button" class="LightgardenYml__composeBtn" data-role="yml-compose-img" title="图片">${lgIcon("iconImage")}</button>
        <button type="button" class="LightgardenYml__composeBtn" data-role="yml-compose-loc" title="地点">${lgIcon("iconGlobe")}</button>
        <button type="button" class="LightgardenYml__composeBtn" data-role="yml-reload" title="重新从磁盘读取（会丢弃没发布的改动）">${lgIcon("iconRefresh")}</button>
        <span class="LightgardenYml__composeSpring"></span>
        <button type="button" class="LightgardenYml__send" data-role="yml-publish" title="写回 lumina.yml 并部署">发布</button>
        <button type="button" class="LightgardenYml__send" data-role="yml-compose-send" title="添加（Ctrl+Enter）">添加</button>
      </div>
    </div>`;
  }

  /* 整份文件的表单：这一版只认 lumina.yml，所以只渲染 notes 那一块 */
  function ymlFormHtml(doc, reg, opts) {
    const root = doc && doc.root;
    if (!root) return lgEmpty("iconFile", "这个文件里没有可编辑的数据");
    if (root.kind === "map") {
      const notes = root.entries.find((e) => e.key === "notes");
      if (!notes || !notes.value || notes.value.kind !== "seq") {
        return lgEmpty("iconFile", "lumina.yml 里没有 notes 列表");
      }
      return ymlNotesBlockHtml(notes.value, reg, "root.notes", opts);
    }
    if (root.kind === "seq") return ymlNotesBlockHtml(root, reg, "root", opts);
    return lgEmpty("iconFile", "这个文件不是列表 / 映射，暂时不支持编辑");
  }

  /* ---------- 序列化：新条目 / 新字段 ---------- */

  function ymlEmptyScalar(v) {
    return {
      kind: "scalar", value: v, quote: "", raw: "",
      line: null, col: null, endCol: null, typed: typeof v,
    };
  }

  /* 一整条新碎碎念 → 若干行（'  - date: …' 起头）。只在发布时调用 */
  function ymlItemLines(node, indent) {
    const pad = " ".repeat(indent == null ? 2 : indent);
    const entries = (node && node.entries) || [];
    if (!entries.length) return [`${pad}- ''`];
    const lines = [];
    entries.forEach((e, i) => {
      const head = (i === 0 ? `${pad}- ` : `${pad}  `);
      const v = e.value;
      if (v && v.kind === "seq") {
        const items = (v.items || []).filter((it) => it.node);
        lines.push(`${head}${e.key}:`);
        if (!items.length) lines.push(`${pad}    - ''`);
        items.forEach((it) => lines.push(`${pad}    - ${ymlScalarText(it.node.value, null)}`));
      } else {
        lines.push(`${head}${e.key}: ${ymlScalarText(v ? v.value : "", null)}`);
      }
    });
    return lines;
  }

  /* 给已有条目补一个字段 → 1~N 行 */
  function ymlFieldLines(key, entry, indent) {
    const pad = " ".repeat(indent == null ? 4 : indent);
    const v = entry && entry.value;
    if (v && v.kind === "seq") {
      const items = (v.items || []).filter((it) => it.node);
      return [`${pad}${key}:`].concat(items.length
        ? items.map((it) => `${pad}  - ${ymlScalarText(it.node.value, null)}`)
        : [`${pad}  - ''`]);
    }
    return [`${pad}${key}: ${ymlScalarText(v ? v.value : "", null)}`];
  }

  /* ============================================================
   * 插件主体
   * ============================================================ */

  module.exports = class Lightgarden extends Plugin {
    constructor(options) {
      super(options);
      /* 标签页 UI 状态(只活在内存里):当前视图、选中文档、表单、日志等 */
      this._ui = {
        root: null, view: "queue", logs: [],
        /* 设置页当前分类 + 搜索状态(只活在内存里,见 SETTING_PANES) */
        settingPane: "account", settingFilter: "", settingPre: null, settingPicked: false,
        docSearch: "", docResults: [], docLoading: false,
        selectedDocId: "", form: {}, publishing: false, lastUrl: "",
        /* 发布目标:cnblogs(博客园) / hexo(本地静态博客)。弹窗顶部切换,
           切的时候会重建一次弹窗(先把表单收进内存),两边字段差异较大,
           同屏只渲染当前目标那一套,不容易看花眼 */
        target: "cnblogs",
        /* 当前文档的「笔记属性」(docAttrsId 记住是哪篇的,换文档就重读) */
        docAttrs: null, docAttrsId: "",
        /* 两张表的页码(只在内存里,重开插件回到第 1 页) */
        queuePage: 1, mappedPage: 1, pendingPage: 1,
        cats: [], catsLoading: false, catsFailed: false,
        tags: [], tagsLoading: false, tagsFailed: false, /* 已有标签(建议用) */
        colls: [], collsLoading: false, collsFailed: false, /* 合集 */
        titles: {}, /* docId → 文档标题(博文列表里用) */
        lastActiveDocId: "",
        /* 发布表单现在装在弹窗里:记录当前遮罩,便于重绘时定位 / 关闭 */
        publishModal: null,
        modalStack: [], /* 叠起来的弹窗(选择器子弹窗压在发布弹窗之上) */
        pickerSel: null, /* 「添加文档」弹窗里的多选集合 */
      };
      this._saveTimer = null;
      /* 设置页文本框那点「边打边存」的小延时(见 _wirePaneHexo) */
      this._textTimer = null;
      /* 发布关系日志的串行写链(见 _journalAppend) */
      this._journalChain = null;
    }

    _metaAuth() {
      return metaAuth({
        endpoint: this.data && this.data.metaEndpoint,
        username: this.data && this.data.metaUsername,
        token: this.data && this.data.pat,
        blogId: this.data && this.data.user && this.data.user.blogId,
        blogApp: this.data && this.data.user && this.data.user.blogApp,
      });
    }

    _hasMetaAuth() {
      const auth = this._metaAuth();
      return !!(auth.endpoint && auth.username && auth.token);
    }

    async onload() {
      /* 读插件数据(设置、令牌、关联表、图片缓存),缺的字段补默认值 */
      const stored = await this.loadData(DATA_KEY).catch(() => ({}));
      this.data = stored && typeof stored === "object" ? stored : {};
      if (typeof this.data.pat !== "string") this.data.pat = "";
      if (!this.data.pat && typeof this.data.metaToken === "string") this.data.pat = this.data.metaToken;
      if (typeof this.data.metaEndpoint !== "string") this.data.metaEndpoint = "";
      if (typeof this.data.metaUsername !== "string") this.data.metaUsername = "";
      /* 历史保存的令牌也清洗一次,防止带进不可见字符 */
      this.data.pat = sanitizeMetaToken(this.data.pat);
      if (typeof this.data.user !== "object" || !this.data.user) this.data.user = null;
      if (typeof this.data.defaultDraft !== "boolean") this.data.defaultDraft = false;
      if (typeof this.data.uploadImages !== "boolean") this.data.uploadImages = true;
      if (typeof this.data.autoTags !== "boolean") this.data.autoTags = true;
      if (typeof this.data.openAfterPublish !== "boolean") this.data.openAfterPublish = false;
      if (!Array.isArray(this.data.defaultCatIds)) this.data.defaultCatIds = [];
      /* Hexo 那一套(见 HEXO_DEFAULTS):缺的补默认值,类型不对的按默认值收口 */
      Object.keys(HEXO_DEFAULTS).forEach((k) => {
        const def = HEXO_DEFAULTS[k];
        if (typeof def === "boolean") {
          if (typeof this.data[k] !== "boolean") this.data[k] = def;
        } else if (typeof this.data[k] !== "string") {
          this.data[k] = def;
        }
      });
      if (!HEXO_IMG_MODES.some((m) => m.value === this.data.hexoImageMode)) {
        this.data.hexoImageMode = HEXO_DEFAULTS.hexoImageMode;
      }
      if (!HEXO_STYLE_MODES.some((m) => m.value === this.data.hexoStyleMode)) {
        this.data.hexoStyleMode = HEXO_DEFAULTS.hexoStyleMode;
      }
      if (typeof this.data.hexoMappings !== "object" || !this.data.hexoMappings) {
        this.data.hexoMappings = {};
      }
      /* 两张图床缓存各自独立:博客园一张、PicGo 一张,清空入口也分开 */
      if (typeof this.data.picgoCache !== "object" || !this.data.picgoCache) {
        this.data.picgoCache = {};
      }
      /* 设置里「常驻属性」那张表:[{ key, value }],顺序就是用户排的顺序。
         它不进 HEXO_DEFAULTS(那里只认字符串 / 布尔,数组会被当成类型不对清掉) */
      if (!Array.isArray(this.data.hexoFixedAttrs)) this.data.hexoFixedAttrs = [];
      /* 哪些文档「不要」哪几条常驻属性(在发布弹窗里点移除留下的):
         { docId: ["study", ...] } —— 只影响那一篇,设置里的配置原样保留 */
      if (!this.data.fixedAttrSkips || typeof this.data.fixedAttrSkips !== "object") {
        this.data.fixedAttrSkips = {};
      }
      /* 候选浮层里被用户移除的「记忆」:{ tags: [], categories: [], repodir: [] }。
         标签 / 分类 / 仓库目录每回都是实时扫出来的,插件没法去改思源的数据或
         删掉真实文件夹,所以这里只记「哪些不要出现在候选里」,随时可以恢复。
         按类型分开存,免得删了一个标签,把同名的目录也一起藏了 */
      if (!this.data.suggestHidden || typeof this.data.suggestHidden !== "object") {
        this.data.suggestHidden = {};
      }
      ["tags", "categories", "repodir"].forEach((k) => {
        if (!Array.isArray(this.data.suggestHidden[k])) this.data.suggestHidden[k] = [];
      });
      /* 思源存不下的属性名(带下划线 / 大写 / 中文)存在这里:
         { docId: [{ key, value }] } —— 思源 v3.8 起属性名只许小写字母+数字+连字符,
         像 swiper_index 这种写块属性会被内核直接拒掉,只能由插件替它保管,
         发布时照样原样写进 front-matter */
      if (!this.data.docExtras || typeof this.data.docExtras !== "object") {
        this.data.docExtras = {};
      }
      /* 博客数据视图接管过哪些 yml:{ files: ["habit.yml", ...], active: "habit.yml" }。
         存的是文件名,不是内容 —— 内容永远以磁盘上那份文件为准 */
      if (!this.data.blogYaml || typeof this.data.blogYaml !== "object") {
        this.data.blogYaml = { files: [], active: "" };
      }
      if (!Array.isArray(this.data.blogYaml.files)) this.data.blogYaml.files = [];
      /* 这一版只接管 lumina.yml：之前导入过的别的文件直接从清单里摘掉 */
      this.data.blogYaml.files = this.data.blogYaml.files.filter((f) => f === YML_ONLY_FILE);
      if (typeof this.data.blogYaml.active !== "string") this.data.blogYaml.active = "";
      /* 上次用的发布目标:重开弹窗时直接落回上次那个平台 */
      if (this.data.lastTarget !== "hexo" && this.data.lastTarget !== "cnblogs") {
        this.data.lastTarget = "cnblogs";
      }
      this._ui.target = this.data.lastTarget;
      /* 「添加文档」弹窗里那排「发到」的上次选择("" / cnblogs / hexo)。
         和上面的 lastTarget(发布弹窗的目标)不是一回事:这里还多一个「先不指定」,
         而且它决定的是新加进清单的文档归到哪个平台。老数据没这个字段就沿用
         原来的默认「先不指定」,不会突然替用户选一个平台 */
      if (this.data.lastPickTarget !== "" && this.data.lastPickTarget !== "cnblogs"
          && this.data.lastPickTarget !== "hexo") {
        this.data.lastPickTarget = "";
      }
      /* 发布清单 / 本地关联每页条数(设置页「列表显示」里可改) */
      this.data.listPageSize = normListPageSize(this.data.listPageSize);
      if (typeof this.data.mappings !== "object" || !this.data.mappings) this.data.mappings = {};
      if (typeof this.data.assetCache !== "object" || !this.data.assetCache) this.data.assetCache = {};
      /* 发布清单:用户手动加进来的待发布文档(不是思源全部笔记)。
         首次升级时会在 _queue() 里用已发布关联表铺一份进来。 */
      if (!Array.isArray(this.data.publishQueue)) this.data.publishQueue = null;
      /* 发布关系在 settings 之外另有一份事件日志:旧实例的 onunload 可能用旧内存
         把 settings 整份写回去,这里把日志按顺序重放,刚发布的关联与清单不会跟着丢 */
      await this._journalReplay();

      /* 清掉旧插件(轻迹)遗留的配置键,数据文件里不再留着没用的东西 */
      ["typeGroups", "metricGroups", "types", "dockEnabled", "dockCompact", "dockVisible",
        "attrPrefix", "recordScope", "timeCalcMode", "calendarSource", "markLineWidth",
        "markBgOpacity", "calTabViews"].forEach((k) => delete this.data[k]);

      /* 发布表单的初始值来自默认设置;选中具体文档后由 _loadDocIntoForm 覆盖。
         高级选项一组对应博客园编辑器的「高级选项」区,默认值与官方一致 */
      this._ui.form = {
        title: "", desc: "", tags: [], tagsDirty: false,
        publish: !this.data.defaultDraft, /* 「发布」勾选 = 公开发布;取消 = 存为草稿 */
        homeShow: true, allowComments: true, rss: true, pinned: false,
        perm: 0, postPwd: "", entryName: "", featuredImage: "",
        siteCatId: null, collIds: [],
        uploadImages: this.data.uploadImages,
        autoTags: this.data.autoTags,
        catIds: this.data.defaultCatIds.slice(),
        /* Hexo 侧的落盘字段;元信息(docPath 推出的那部分)由 _applyHexoDefaults 填 */
        docPath: "", hexoDir: "", hexoFileName: "",
        hexoDeploy: this.data.hexoAutoDeploy !== false,
      };

      this.addIcons(ICON_SVG);

      const plugin = this;

      /* 标签页类型:主界面(发布中心) */
      this.addTab({
        type: TAB_TYPE,
        init() {
          const tab = this;
          tab.render = (optContainer) =>
            plugin.renderTab(optContainer || tab.element);
          /* 兜底先渲染一次:个别版本不主动调 render */
          plugin.renderTab(tab.element);
        },
      });

      /* 命令:打开发布中心(默认键 ⌥⌘N,可在 设置 → 快捷键 里改) */
      this.addCommand({
        langKey: "打开发布中心",
        hotkey: "⌥⌘N",
        callback: () => {
          this._rememberActiveDoc();
          this.openTab();
        },
      });

      /* 顶栏图标:发布中心入口 */
      try {
        this.addTopBar({
          icon: ICON_ID,
          title: NAME,
          position: "right",
          callback: () => {
            this._rememberActiveDoc();
            this.openTab();
          },
        });
      } catch (e) {
        console.warn(`${NAME}: 顶栏按钮注册失败`, e);
      }

      /* 上次配置过 PAT 但还没拿到账号信息(比如上次验证失败)时,静默验证一次 */
      if (this._hasMetaAuth() && !this.data.user) {
        this._verifyPat().catch(() => {});
      }
    }

    /* 打开发布中心前,把当时正在看的文档记下来 —— 发布页提供
       「用当前文档」快捷入口,省得用户再去搜索列表里找一遍 */
    _rememberActiveDoc() {
      try {
        if (typeof getActiveEditor === "function") {
          const ed = getActiveEditor();
          if (ed && ed.doc && ed.doc.id) {
            this._ui.lastActiveDocId = ed.doc.id;
            /* 标题异步补上,快捷按钮上就能显示文档名 */
            const id = ed.doc.id;
            if (this._ui.titles[id] === undefined) {
              docTitle(id).then((t) => {
                this._ui.titles[id] = t;
              }).catch(() => {
                this._ui.titles[id] = "";
              });
            }
          }
        }
      } catch (e) { /* 忽略 */ }
    }

    onunload() {
      this._ymlCloseMenu();
      if (this._selOutside) document.removeEventListener("click", this._selOutside);
      this._flushSave();
    }

    openTab() {
      if (typeof openTab !== "function") {
        showMessage(`${NAME}:当前环境不支持打开标签页`, "error");
        return;
      }
      openTab({
        app: this.app,
        custom: {
          id: this.name + TAB_TYPE,
          icon: ICON_ID,
          title: `${NAME} · 发布中心`,
          data: {},
        },
      });
    }

    /* —— 数据落盘(防抖;卸载时兜底冲一次) —— */
    /* ============================================================
     * 发布关系日志(独立于 settings 的一份事件流)
     *   mappings / publishQueue 只放在 settings 里不安全:手机端一次发布后,
     *   思源可能触发插件重载,旧实例 onunload 的 _flushSave() 会用它的旧内存
     *   把整份 settings 写回磁盘,刚发布的映射和发布清单就被覆盖回空。
     *   所以每次关系变化额外追加一条小事件到 publishJournal(不同文件),
     *   onload 时按顺序重放。settings 仍然是主数据,老用户迁移不需要脚本。
     * ============================================================ */
    _journalClone(value) {
      try { return JSON.parse(JSON.stringify(value)); } catch (e) { return value; }
    }

    /* 追加事件:同一实例内串行;每次先读盘再追加,不能缓存旧数组 ——
       两个实例同时写时,缓存会让后一个把前一个的事件吃掉。
       写失败只警告,不打断正常发布(settings 里仍有那一份)。 */
    _journalAppend(events) {
      const list = (Array.isArray(events) ? events : [events]).filter((e) => e && typeof e === "object");
      if (!list.length) return Promise.resolve();
      if (typeof this.saveData !== "function" || typeof this.loadData !== "function") return Promise.resolve();
      /* 给这一批事件各发一个唯一 uid:两个实例同时写同一份日志时后写的会盖掉先写的,
         写完后读回来自查,少了就并入再写,直到自己的事件都能在盘里看到 */
      const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const own = list.map((ev, i) => Object.assign({}, ev, { t: Date.now(), uid: `${stamp}-${i}`, seq: 0 }));
      const run = async () => {
        for (let attempt = 0; attempt < 6; attempt++) {
          let stored = null;
          try { stored = await this.loadData(JOURNAL_KEY); } catch (e) { stored = null; }
          const events = stored && Array.isArray(stored.events) ? stored.events.slice() : [];
          const have = new Set(events.map((ev) => ev && ev.uid).filter(Boolean));
          let seq = events.reduce((max, ev) => Math.max(max, Number(ev && ev.seq) || 0), 0);
          let added = 0;
          own.forEach((ev) => {
            if (have.has(ev.uid)) return;
            seq += 1;
            events.push(Object.assign({}, ev, { seq }));
            added += 1;
          });
          if (added) {
            /* 只留最近 4000 条:关系变动是小事件,够用很久,也不会无限涨 */
            await this.saveData(JOURNAL_KEY, { version: 1, events: events.slice(-4000) });
          }
          let check = null;
          try { check = await this.loadData(JOURNAL_KEY); } catch (e) { check = null; }
          const kept = new Set((check && Array.isArray(check.events) ? check.events : [])
            .map((ev) => ev && ev.uid).filter(Boolean));
          if (own.every((ev) => kept.has(ev.uid))) return;
          await new Promise((r) => setTimeout(r, 20 * (attempt + 1)));
        }
        console.warn(`${NAME}:发布关系日志被并发写入覆盖,重试后仍未确认写入`);
      };
      this._journalChain = (this._journalChain || Promise.resolve()).then(run, run)
        .catch((e) => {
          console.warn(`${NAME}:写发布关系日志失败`, e);
        });
      return this._journalChain;
    }

    /* 把一条事件应用到内存数据。按事件发生顺序重放,重复重放同一版日志结果一致:
       同一个 docId 的映射后写覆盖先写;队列项用 queue-set 整项覆盖,queue-remove 删除 */
    _journalApply(ev) {
      if (!ev || typeof ev !== "object") return;
      const docId = String(ev.docId || "");
      if (ev.type === "mapping") {
        if (!this.data.mappings || typeof this.data.mappings !== "object") this.data.mappings = {};
        if (!docId) return;
        if (ev.record && typeof ev.record === "object") this.data.mappings[docId] = ev.record;
        else delete this.data.mappings[docId];
        return;
      }
      if (ev.type === "hexo-mapping") {
        if (!this.data.hexoMappings || typeof this.data.hexoMappings !== "object") this.data.hexoMappings = {};
        if (!docId) return;
        if (ev.record && typeof ev.record === "object") this.data.hexoMappings[docId] = ev.record;
        else delete this.data.hexoMappings[docId];
        return;
      }
      if (ev.type === "mappings-clear") {
        if (ev.plat === "hexo") this.data.hexoMappings = {};
        else this.data.mappings = {};
        return;
      }
      if (ev.type === "queue-set") {
        if (!Array.isArray(this.data.publishQueue)) this.data.publishQueue = [];
        const item = ev.item;
        if (!item || !item.id) return;
        const at = this.data.publishQueue.findIndex((x) => x && x.id === item.id);
        if (at >= 0) this.data.publishQueue[at] = this._journalClone(item);
        else this.data.publishQueue.push(this._journalClone(item));
        return;
      }
      if (ev.type === "queue-remove") {
        if (!Array.isArray(this.data.publishQueue)) this.data.publishQueue = [];
        this.data.publishQueue = this.data.publishQueue.filter((x) => !x || x.id !== ev.id);
      }
    }

    /* 读日志并重放;日志文件还不存在 / 损坏就当空,继续用 settings 里的关系 */
    async _journalReplay() {
      if (typeof this.loadData !== "function") return;
      try {
        const stored = await this.loadData(JOURNAL_KEY);
        const events = stored && Array.isArray(stored.events) ? stored.events : [];
        events.forEach((ev) => this._journalApply(ev));
      } catch (e) { /* 不影响插件启动 */ }
    }

    /* 延后一点落盘,合并短时间内的多次改动(登录弹窗里每个字符都会调它) */
    saveDataSoon() {
      if (this._saveTimer) return;
      this._saveTimer = setTimeout(() => this._flushSave(), 800);
    }

    /* 等写盘真的完成再返回的版本。
       发布成功这种「写下去就完事」的操作必须用它:思源在插件写完 storage 之后
       会触发一次插件重载(reload plugins ... dataChanges=[QingYuan]),
       如果只是排队写、不等落盘,随后那次重载读到的可能还是旧数据,
       结果就是「本地关联」里刚出现的记录刷新后又没了。 */
    async _flushSaveAsync() {
      if (this._saveTimer) {
        clearTimeout(this._saveTimer);
        this._saveTimer = null;
      }
      if (this._textTimer) {
        clearTimeout(this._textTimer);
        this._textTimer = null;
      }
      if (!this.data) return;
      /* 自己写文件是同步的,写完就是写完 */
      if (this._writeSettingsPretty()) return;
      try {
        await this.saveData(DATA_KEY, this.data);
      } catch (e) {
        console.warn(`${NAME}:保存数据失败`, e);
      }
    }

    /* 发布记录的自愈:上面虽然改成了等落盘,但思源那次重载的时序仍不一定完全可控 ——
       过几秒回头看一眼盘里到底有没有这条记录,没有就补写一遍 */
    _verifyHexoRecord(docId, record) {
      setTimeout(async () => {
        if (typeof this.loadData !== "function") return;
        try {
          const stored = await this.loadData(DATA_KEY).catch(() => null);
          const kept = stored && stored.hexoMappings && stored.hexoMappings[docId];
          if (kept) return; /* 落盘正常 */
          if (!this.data.hexoMappings) this.data.hexoMappings = {};
          this.data.hexoMappings[docId] = record;
          await this._flushSaveAsync();
          console.warn(`${NAME}:发布记录没落盘,已补写一次`);
        } catch (e) { /* 校验失败不影响已经完成的发布 */ }
      }, 3000);
    }

    _flushSave() {
      if (this._saveTimer) {
        clearTimeout(this._saveTimer);
        this._saveTimer = null;
      }
      if (this._textTimer) {
        clearTimeout(this._textTimer);
        this._textTimer = null;
      }
      if (!this.data) return;
      /* 桌面端优先自己写(缩进过的 JSON,文件打开能看懂);
         拿不到工作空间路径或写失败,再退回思源的 saveData */
      if (this._writeSettingsPretty()) return;
      /* 思源的签名是 saveData(storageName, data) —— 存储名在前、数据在后。
         以前这里写反了(把整个数据对象当成了文件名),写入必然失败,又被下面的
         catch 静默吞掉,结果就是插件一条数据都存不下来:刷新一下令牌就没了。 */
      this.saveData(DATA_KEY, this.data).catch((e) =>
        console.warn(`${NAME}:保存数据失败`, e)
      );
    }

    /* 自己写设置文件,而不是走 saveData ——
       思源内部是 JSON.stringify(data),整份数据糊成一行,人和工具都没法看。
       这里写一份缩进 2 格的,和 saveData 落在**同一个文件**上,
       内容完全等价,loadData 照样读得回来。
       注意目录名要用 this.name(插件名 QingYuan),不是品牌常量 Lightgarden ——
       思源的 saveData 就是按插件名分目录的,写错了等于把数据丢到另一个地方。 */
    _writeSettingsPretty() {
      const env = hexoNodeEnv();
      if (!env) return false;
      const ws = workspaceDir();
      if (!ws) return false;
      const dirName = String(this.name || "").trim();
      if (!dirName) return false;
      try {
        const file = joinPath(env.path, ws, "data", "storage", "petal", dirName, DATA_KEY);
        env.fs.mkdirSync(env.path.dirname(file), { recursive: true });
        env.fs.writeFileSync(file, JSON.stringify(this.data, null, 2), "utf8");
        return true;
      } catch (e) {
        console.warn(`${NAME}:写设置文件失败,改走思源存储`, e);
        return false;
      }
    }

    /* ============================================================
     * 标签页骨架:左侧图标栏 + 右侧内容
     * 侧栏结构 1:1 复刻 LiteDo(轻办):头像 / 图标组 / 底部设置
     * ============================================================ */

    renderTab(container) {
      if (!container) return;
      container.classList.add("fn__flex-1", "LightgardenTab");
      container.innerHTML = `
        <div class="LightgardenTab__body">
          <div class="LightgardenSidebar">
            <div class="LightgardenSidebar__avatar" data-role="account"></div>
            <nav class="LightgardenSidebar__nav" data-role="nav"></nav>
            <div class="LightgardenSidebar__bottom" data-role="nav-bottom"></div>
          </div>
          <main class="LightgardenMain" data-role="main"></main>
        </div>
      `;
      this._ui.root = container;
      this._paintNav();
      this._paintAccount();
      this._switchView(this._ui.view || "queue");
    }

    /* 导航项渲染成「只有图标」的方块按钮,文字放进 title 提示。
       图标外面包一层 span(与 LiteDo 一致):基类 .LightgardenIcon 是 14px 且在
       index.css 末尾,同权重会盖掉尺寸,包一层后用 .LightgardenNav__icon > svg 才稳 */
    _navItemHtml(key, icon, tip) {
      return `
        <button type="button" class="LightgardenNav__item${this._ui.view === key ? " LightgardenNav__item--active" : ""}${key === "settings" && this._needSetup() ? " LightgardenNav__item--warn" : ""}"
                data-view="${key}" title="${escHtml(tip)}">
          <span class="LightgardenNav__icon">${lgIcon(icon)}</span>
        </button>
      `;
    }

    /* 设置项还没配好时长个小红点提醒。
       两条发布通道都算:只用 Hexo 的话,博客园未登录不该一直挂着红点 */
    _needSetup() {
      return !this.data.pat && !String(this.data.hexoRoot || "").trim();
    }

    _paintNav() {
      const root = this._ui.root;
      if (!root) return;
      const navBox = root.querySelector('[data-role="nav"]');
      const bottomBox = root.querySelector('[data-role="nav-bottom"]');
      if (navBox) {
        /* 上面四个:收集发布清单 + 两个平台各自的工作台 + 博客数据(_data 的 yml)。
           前三个是「发文章」,最后一个是「改站点数据」,所以排在 Hexo 后面。
           下面一个:设置 */
        navBox.innerHTML =
          this._navItemHtml("queue", "iconInbox", "发布清单 · 管理要发布的文档") +
          this._navItemHtml("cnblogs", "iconCloud", "博客园 · 账号、待发布与已发布") +
          this._navItemHtml("hexo", "iconFileText", "Hexo · 博客仓库、待发布与已发布") +
          this._navItemHtml("blogdata", "iconDatabase", "博客数据 · source/_data 里的 yml");
      }
      if (bottomBox) {
        bottomBox.innerHTML =
          this._navItemHtml("settings", "iconSettings", "令牌、默认选项与数据管理");
      }
      root.querySelectorAll(".LightgardenNav__item").forEach((el) => {
        el.addEventListener("click", () => this._switchView(el.dataset.view));
      });
    }

    /* 侧栏顶部头像的地址:自己设的 > 博客园账号带的 > 默认渐变图。
       思源把 <工作空间>/data/public 挂成 /public/,末尾带个时间戳是为了
       换头像之后不被浏览器缓存住 */
    _avatarUrl() {
      const rel = String(this.data.avatarPath || "").trim();
      if (!rel) return "";
      return "/" + rel.replace(/^\/+/, "") + "?t=" + (this.data.avatarAt || 0);
    }

    /* 选一张图当头像:写进 data/public,老文件顺手清掉 */
    async _pickAvatar(file) {
      const env = hexoNodeEnv();
      const ws = workspaceDir();
      if (!env || !ws) {
        showMessage(`${NAME}:请在思源桌面端设置头像`, "error");
        return;
      }
      const ext = String((file && file.name) || "").split(".").pop().toLowerCase();
      if (!["png", "jpg", "jpeg", "webp", "gif"].includes(ext)) {
        showMessage(`${NAME}:头像只支持 png / jpg / webp / gif`, "error");
        return;
      }
      try {
        const buf = await file.arrayBuffer();
        if (!buf || !buf.byteLength) throw new Error("读不到图片内容");
        if (buf.byteLength > 4 * 1024 * 1024) throw new Error("图片太大了,请控制在 4MB 以内");
        const dir = joinPath(env.path, ws, "data", AVATAR_ROOT, this.name);
        env.fs.mkdirSync(dir, { recursive: true });
        const name = `${AVATAR_PREFIX}.${ext}`;
        env.fs.writeFileSync(joinPath(env.path, dir, name), Buffer.from(buf));
        /* 换了扩展名时把旧的清掉,别在这个目录里留垃圾 */
        try {
          env.fs.readdirSync(dir).forEach((n) => {
            if (String(n).indexOf(AVATAR_PREFIX + ".") === 0 && n !== name) {
              env.fs.unlinkSync(joinPath(env.path, dir, String(n)));
            }
          });
        } catch (e) { /* 清不掉也不影响用 */ }
        this.data.avatarPath = `${AVATAR_ROOT}/${this.name}/${name}`;
        this.data.avatarAt = Date.now();
        this._flushSave();
        this._paintAccount();
        this._paintSetMain();
        showMessage(`${NAME}:头像已更新`);
      } catch (e) {
        showMessage(`${NAME}:设置头像失败 —— ${errText(e)}`, "error");
      }
    }

    /* 恢复默认头像(只清插件自己的那张,不碰 public 里别的东西) */
    _clearAvatar() {
      const rel = String(this.data.avatarPath || "").trim();
      if (!rel) return;
      const env = hexoNodeEnv();
      const ws = workspaceDir();
      if (env && ws) {
        try {
          env.fs.unlinkSync(joinPath(env.path, ws, "data", rel.replace(/\//g, "\\")));
        } catch (e) { /* 文件已经没了就算了 */ }
      }
      this.data.avatarPath = "";
      this.data.avatarAt = 0;
      this._flushSave();
      this._paintAccount();
      this._paintSetMain();
      showMessage(`${NAME}:已恢复默认头像`);
    }

    /* 侧栏顶部的头像:连接后显示博客园头像,否则显示默认渐变头像。
       它只是个「身份展示」,不做任何交互 —— 点击不跳转、不切视图,
       title 也只报是谁,别再写「点击前往设置」引着人去点
       (换令牌 / 换头像都在底部齿轮里的设置页) */
    _paintAccount() {
      const box = this._ui.root && this._ui.root.querySelector('[data-role="account"]');
      if (!box) return;
      const user = this.data.user;
      const on = !!(user && user.displayName);
      /* 头像优先级:自己设的 > 博客园账号带的 > 默认渐变图。
         插件现在两个平台都支持,不该再被博客园头像绑死 */
      const custom = this._avatarUrl();
      box.title = custom
        ? "自定义头像"
        : (on
          ? `${user.displayName}${user.blogApp ? `(${user.blogApp})` : ""}`
          : "未设置头像");
      box.innerHTML = `<img src="${escHtml(custom || (on && user.avatar ? fixUrl(user.avatar) : DEFAULT_AVATAR))}" alt="" draggable="false">`;
      /* 纯展示:不挂 click,点击不给任何反馈(也不跳设置页) */
      box.onclick = null;
    }

    /* 视图切换只翻转类名,不重建 DOM。
       重建的代价:光标底下的按钮被换掉,mouseout 发不出去,Chromium 会把
       :hover 卡在新元素上 —— 表现为「鼠标移走了背景色还在」;而且新元素是
       直接以最终状态出现的,CSS transition 没机会跑,切换时高亮只能硬跳。 */
    _syncNav() {
      const root = this._ui.root;
      if (!root) return;
      root.querySelectorAll(".LightgardenNav__item").forEach((el) => {
        el.classList.toggle("LightgardenNav__item--active", el.dataset.view === this._ui.view);
        el.classList.toggle("LightgardenNav__item--warn",
          el.dataset.view === "settings" && this._needSetup());
      });
    }

    _switchView(view, opts) {
      if (!["queue", "cnblogs", "hexo", "blogdata", "settings"].includes(view)) return;
      /* 离开(或重进)发布页前先把弹窗里的表单值收进内存,再收掉弹窗 ——
         弹窗挂在 document.body 上,不清掉会一直盖在新视图上面。 */
      if (this._ui.view && this._ui.view !== "settings" && !(opts && opts.keepForm)) this._collectPublishForm();
      this._ui.view = view;
      /* 离开博客数据页就把绘制目标摘掉:那份 yml 的重绘不该写进别的视图 */
      if (view !== "blogdata") this._ymlEl = null;
      this._clearModals();
      this._syncNav();
      const main = this._ui.root && this._ui.root.querySelector('[data-role="main"]');
      if (!main) return;
      if (view === "queue") this._renderQueueView(main);
      else if (view === "cnblogs") this._renderCnblogsView(main);
      else if (view === "hexo") this._renderHexoView(main);
      else if (view === "blogdata") this._renderYamlView(main);
      else this._renderSettingsView(main);
    }

    /* 当前视图若是某个平台的工作台,就把该平台相关的表重画一遍
       (发布成功、解除关联之后都要刷新) */
    _refreshPlatformViews() {
      if (this._ui.view === "queue") this._paintQueue();
      else if (this._ui.view === "cnblogs" || this._ui.view === "hexo") {
        this._paintPending(this._ui.view);
        this._paintMappedList(this._ui.view);
      }
    }

    /* 页头(页面标题 + 说明 + 右侧动作)已按需求整体移除:
       三个视图都直接从内容卡片开始,不再有顶部的标题横条与那个渐变图标块。
       (设置页的「卡片 + 行」也换成了轻语那套:SETTING_PANES 描述结构,
        由 _paintSetMain 渲染分组卡片与设置项 —— 原先的 _sectionHtml / _setRowHtml 已删除) */


    /* ============================================================
     * 视图一:发布清单
     *   「要发什么」在这一页:收集文档、看全局状态。
     *   「发到哪个平台、发得怎么样」归下面两个平台工作台。
     * ============================================================ */

    _renderQueueView(main) {
      this._clearModals();

      main.innerHTML = `
        <div class="LightgardenView LightgardenPublish">
          ${this._publishStatsHtml()}

          <section class="LightgardenSection">
            <div class="LightgardenSection__head">
              <div class="LightgardenSection__name">发布清单<span class="LightgardenSection__count" data-role="queue-count"></span></div>
              <button type="button" class="LightgardenBtn LightgardenBtn--primary LightgardenBtn--small" data-role="add-docs">
                ${lgIcon("iconAdd")}添加文档
              </button>
            </div>
            <div class="LightgardenSection__hint">
              把要发的文档收进来,再点「发布到」的芯片把它加进博客园 / Hexo 的发布视图(可以两个都点);真正发布在对应的平台工作台里做。右键一行可以移除。
            </div>
            <div class="LightgardenTableScroll">
              <table class="LightgardenTable LightgardenDocTable LightgardenDbTable">
                <colgroup>
                  <col class="LightgardenDocTable__c-name">
                  <col class="LightgardenDocTable__c-target">
                  <col class="LightgardenDocTable__c-time">
                  <col class="LightgardenDocTable__c-state">
                </colgroup>
                <thead>
                  <tr>
                    ${this._dbHead("iconFile", "文档名称", "", 3)}
                    ${this._dbHead("iconCloud", "发布到", "", 2)}
                    ${this._dbHead("iconInbox", "加入时间", "", 4)}
                    ${this._dbHead("iconCheck", "状态", "", 1)}
                  </tr>
                </thead>
                <tbody data-role="queue-list"></tbody>
              </table>
            </div>
            <div data-role="queue-pager"></div>
          </section>
        </div>
      `;

      this._paintQueue();
      this._refreshQueueTitles();
      main.querySelector('[data-role="add-docs"]').addEventListener("click", () => this._openAddDocsModal());
      this._wireStatCards(main);
    }

    /* 统计卡可点:弹出对应的明细列表 */
    _wireStatCards(main) {
      main.querySelectorAll(".LightgardenStatCard[data-stat]").forEach((el) => {
        el.addEventListener("click", () => this._openStatModal(el.dataset.stat));
        el.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); this._openStatModal(el.dataset.stat); }
        });
      });
    }

    /* ============================================================
     * 视图二 / 三:平台工作台(博客园 · Hexo)
     *   两个平台要办的事差得太远 —— 一个要联网、有账号与分类合集,
     *   一个是本地文件、有仓库路径、要跑部署 —— 所以各给一页。
     *   结构一样:顶部信息卡 + 待发布 + 已发布。
     *   「添加文档」只归发布清单管:这里不给添加入口,只留一条去清单的路,
     *   免得两处都能加、清单里的分配状态对不上。
     * ============================================================ */

    _renderCnblogsView(main) {
      this._renderPlatformView(main, "cnblogs");
    }

    _renderHexoView(main) {
      this._renderPlatformView(main, "hexo");
    }

    _renderPlatformView(main, platform) {
      this._clearModals();
      const isHexo = platform === "hexo";
      const name = isHexo ? "Hexo" : "博客园";
      main.innerHTML = `
        <div class="LightgardenView LightgardenPublish">
          ${isHexo ? this._hexoStatusHtml() : this._cnblogsStatusHtml()}

          <section class="LightgardenSection">
            <div class="LightgardenSection__head">
              <div class="LightgardenSection__name">待发布<span class="LightgardenSection__count" data-role="pending-count"></span></div>
              <button type="button" class="LightgardenBtn LightgardenBtn--ghost LightgardenBtn--small" data-role="goto-queue"
                      title="添加文档请到「发布清单」">
                ${lgIcon("iconInbox")}去发布清单
              </button>
            </div>
            <div class="LightgardenSection__hint">
              发布清单里勾了「${name}」、还没发出去的文档。${isHexo
                ? "点行尾的纸飞机就发到博客仓库,元信息取自文档的「笔记属性」。"
                : "点行尾的纸飞机填好摘要与分类就能发出去。"}
              要加新文档,请到「发布清单」点「添加文档」并勾上${name}。
            </div>
            <div class="LightgardenTableScroll">
              <table class="LightgardenTable LightgardenDocTable LightgardenDbTable">
                <colgroup>
                  <col class="LightgardenDocTable__c-name">
                  <col class="LightgardenDocTable__c-time">
                  <col class="LightgardenDocTable__c-state">
                  <col class="LightgardenDocTable__c-act">
                </colgroup>
                <thead>
                  <tr>
                    ${this._dbHead("iconFile", "文档名称", "", 3)}
                    ${this._dbHead("iconInbox", "加入时间", "", 4)}
                    ${this._dbHead("iconCheck", "状态", "", 1)}
                    ${this._dbHead("iconMore", "操作", "LightgardenTable__act", 0)}
                  </tr>
                </thead>
                <tbody data-role="pending-list"></tbody>
              </table>
            </div>
            <div data-role="pending-pager"></div>
          </section>

          <section class="LightgardenSection">
            <div class="LightgardenSection__head">
              <div class="LightgardenSection__name">已发布<span class="LightgardenSection__count" data-role="mapped-count"></span></div>
            </div>
            <div class="LightgardenSection__hint">
              ${isHexo
                ? "发到博客仓库的每一篇。点「发布到」的 Hexo 芯片(或操作里的链接图标)可以看到文件位置,还能重新发布 / 解除关联。"
                : "发到博客园的每一篇。点「发布到」的博客园芯片(或操作里的链接图标)可以看到博文地址,还能重新发布 / 解除关联。"}
            </div>
            <div class="LightgardenTableScroll" data-role="mapped-list"></div>
            <div data-role="mapped-pager"></div>
          </section>
        </div>
      `;

      this._paintPending(platform);
      this._paintMappedList(platform);
      this._refreshQueueTitles();
      if (!isHexo) this._ensureTaxonomy();
      /* 这里只跳过去,不直接开添加弹窗 —— 添加与分配始终发生在发布清单 */
      const goQueue = main.querySelector('[data-role="goto-queue"]');
      if (goQueue) goQueue.addEventListener("click", () => this._switchView("queue"));
      const goSet = main.querySelector('[data-role="goto-settings"]');
      if (goSet) goSet.addEventListener("click", () => this._switchView("settings"));
      /* 头像:点一下可以填/换图片地址(接口拿不到头像时的兜底) */
      const avEl = main.querySelector('[data-role="edit-avatar"]');
      if (avEl) avEl.addEventListener("click", () => this._openAvatarModal());
    }

    /* 博客园的信息卡(账号资料卡):
       头像 / 昵称 / 账号 / 博客地址 / 默认分类合集 / 连接状态。
       MetaWeblog 不返回头像,所以没头像时不用灰方块,改画一个「首字头像」——
       按昵称算固定色相,同一个账号每次都同一个颜色,看着像是设计好的,而不是裂图 */
    _cnblogsStatusHtml() {
      const user = this.data.user;
      const on = !!(user && user.displayName);
      const name = on ? String(user.displayName) : "还没连接博客园";
      const blogApp = on ? String(user.blogApp || "") : "";
      const cats = Array.isArray(this.data.defaultCatIds) ? this.data.defaultCatIds.length : 0;
      const colls = Array.isArray(this.data.defaultCollIds) ? this.data.defaultCollIds.length : 0;

      const avatar = on && user.avatar
        ? `<img src="${escHtml(fixUrl(user.avatar))}" alt="">`
        : `<span class="LightgardenProfile__letter" style="--lg-h:${avatarHue(name)}">${escHtml(avatarInitial(name))}</span>`;

      /* 第二行:博客地址(可点) + 默认分类/合集的小标签 */
      const bits = [];
      if (blogApp) {
        const url = `https://www.cnblogs.com/${blogApp}/`;
        bits.push(`<a class="LightgardenProfile__link" href="${escHtml(url)}" target="_blank"
                      title="打开博客首页">${escHtml(`www.cnblogs.com/${blogApp}`)}${lgIcon("iconLink")}</a>`);
      }
      if (cats) bits.push(`<span class="LightgardenProfile__chip">默认分类 ${cats}</span>`);
      if (colls) bits.push(`<span class="LightgardenProfile__chip">默认合集 ${colls}</span>`);
      if (!cats && !colls) {
        bits.push(`<span class="LightgardenProfile__hint">没设默认,发布时逐个选</span>`);
      }

      return `
        <div class="LightgardenProfile${on ? "" : " LightgardenProfile--off"}">
          <div class="LightgardenProfile__avatar${on ? " LightgardenProfile__avatar--pick" : ""}"${on
            ? ` data-role="edit-avatar" title="点一下设置头像"` : ""}>${avatar}</div>
          <div class="LightgardenProfile__body">
            <div class="LightgardenProfile__head">
              <span class="LightgardenProfile__name">${escHtml(name)}</span>
              ${blogApp ? `<span class="LightgardenProfile__account">@${escHtml(blogApp)}</span>` : ""}
              <span class="LightgardenProfile__state${on ? " LightgardenProfile__state--on" : ""}">
                <i class="LightgardenProfile__dot"></i>${on ? "已连接" : "未连接"}
              </span>
            </div>
            <div class="LightgardenProfile__meta">${bits.join("")}</div>
          </div>
          <button type="button" class="LightgardenBtn LightgardenBtn--small" data-role="goto-settings">${lgIcon("iconSettings")}去设置</button>
        </div>`;
    }

    /* 头像地址可以手动指定:开放接口那枚令牌不一定被接受(只对 MetaWeblog 有效时
       就拿不到头像),这里让用户把博客园头像的图片地址贴进来,一劳永逸 */
    _openAvatarModal() {
      const cur = (this.data.user && this.data.user.avatar) || "";
      const body = `
        <div class="LightgardenField">
          <input class="LightgardenInput" data-role="avatar-url" spellcheck="false"
                 value="${escHtml(cur)}" placeholder="https://… 头像图片地址">
          <div class="LightgardenField__hint">
            在博客园的头像上右键「复制图片地址」贴到这里;留空就恢复成「昵称首字」自动生成的头像。
          </div>
        </div>`;
      this._openModal({
        title: "设置头像",
        bodyHtml: body,
        footHtml: `<button type="button" class="LightgardenBtn LightgardenBtn--ghost LightgardenBtn--small" data-role="modal-close">取消</button>
                   <button type="button" class="LightgardenBtn LightgardenBtn--primary LightgardenBtn--small" data-role="modal-ok">保存</button>`,
        onMount: (mask) => {
          const input = mask.querySelector('[data-role="avatar-url"]');
          if (!input) return;
          setTimeout(() => { try { input.focus(); input.select(); } catch (e) { /* 忽略 */ } }, 30);
          input.addEventListener("keydown", (e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            const ok = mask.querySelector('[data-role="modal-ok"]');
            if (ok) ok.click();
          });
        },
        onConfirm: (mask) => {
          const input = mask.querySelector('[data-role="avatar-url"]');
          const url = String((input && input.value) || "").trim();
          this.data.user = this.data.user || {};
          this.data.user.avatar = url;
          this._flushSave();
          if (this._ui.view === "cnblogs") this._switchView("cnblogs");
          showMessage(url ? `${NAME}:头像已更新` : `${NAME}:已恢复首字头像`);
        },
      });
    }

    /* Hexo 的信息卡:仓库在哪、图往哪传、用什么命令部署 —— 全是只读回显,
       要改就去设置页(那儿有「检测」能一次验完) */
    _hexoStatusHtml() {
      const root = String(this.data.hexoRoot || "").trim();
      const mode = (HEXO_IMG_MODES.find((m) => m.value === this.data.hexoImageMode) || HEXO_IMG_MODES[0]).label;
      const cmd = String(this.data.hexoDeployCmd || "").trim();
      const rows = [
        ["博客根目录", root || "还没填 —— 去设置页选一下 Hexo 的仓库目录", !!root],
        ["文章目录", String(this.data.hexoSubdir || HEXO_DEFAULTS.hexoSubdir), !!root],
        ["本地图片", mode, true],
        ["部署命令", cmd ? `${cmd}${this.data.hexoAutoDeploy !== false ? "(发布后自动执行)" : "(不自动执行)"}` : "没有配,发布后需要自己部署", !!cmd],
      ];
      return `
        <div class="LightgardenInfo">
          <div class="LightgardenInfo__body">
            <div class="LightgardenInfo__title">Hexo</div>
            ${rows.map((r) => `
              <div class="LightgardenInfo__row">
                <span class="LightgardenInfo__key">${escHtml(r[0])}</span>
                <span class="LightgardenInfo__val${r[2] ? "" : " LightgardenInfo__val--off"}">${escHtml(r[1])}</span>
              </div>`).join("")}
          </div>
          <button type="button" class="LightgardenBtn LightgardenBtn--small" data-role="goto-settings">${lgIcon("iconSettings")}去设置</button>
        </div>`;
    }

    /* 选中某篇文档 → 预填表单 → 打开发布弹窗(顺手在列表里高亮这一行) */
    async _openPublishForDoc(docId) {
      if (!docId) { showMessage(`${NAME}:请先选择要发布的文档`, "error"); return; }
      if (this._ui.selectedDocId !== docId) {
        /* 换文档时清掉上一篇的「标签已手改」标记,让新文档的 #标签# 能重新预填 */
        this._ui.form.tags = [];
        this._ui.form.tagsDirty = false;
      }
      /* 在某个平台的工作台里点发布,就直接落到那个平台 ——
         弹窗里也不会再给切换项,免得点错发到另一边去 */
      if (this._ui.view === "cnblogs" || this._ui.view === "hexo") {
        this._ui.target = this._ui.view;
      } else {
        /* 清单里可能同时勾了博客园和 Hexo:先落在「还有没发完」的那个平台上,
           两边的发布表单差得远,一个个来 */
        const item = this._queue().find((it) => it.id === docId);
        const targets = this._queueTargets(item);
        const done = this._recordsOf(docId).map((r) => r.plat);
        const next = targets.find((t) => !done.includes(t));
        if (next) this._ui.target = next;
      }
      this._ui.selectedDocId = docId;
      await this._loadDocIntoForm(docId);
      this._paintQueue();
      this._openPublishModal();
    }

    /* 发布弹窗:顶部先选发布目标(博客园 / Hexo),下面是该平台要填的字段。
       两个平台关心的东西不一样 —— 博客园有个人分类·合集·访问权限,Hexo 只关心
       分类·保存位置·文件名 —— 所以切换目标时重建一次弹窗(先把表单收进内存),
       同屏只出现当前这一套,不至于看花眼。 */
    _openPublishModal() {
      const form = this._ui.form = this._ui.form || {};
      const docId = this._ui.selectedDocId;
      const isHexo = this._ui.target === "hexo";
      /* 每次打开(含切换平台重建)都从空白日志开始:底部那块平时是收起的,
         点下发布才展开,免得空日志区把「笔记属性」挤出可视区 */
      this._ui.logs = [];
      const rec = this._recordOf(docId, isHexo ? "hexo" : "cnblogs");
      const docLabel = (rec && rec.title) || form.title || "未选择文档";
      let statusText = "未发布", statusCls = "LightgardenStatusBadge--neutral";
      if (rec) {
        const isDraft = !isHexo && rec.isDraft;
        statusText = isDraft ? "草稿" : "已发布";
        statusCls = isDraft ? "LightgardenStatusBadge--warn" : "LightgardenStatusBadge--ok";
      }

      /* 发布目标切换:两个按钮(不是 radio)—— 点一下重建弹窗,字段整块换掉 */
      const targetSeg = `
        ${this._ui.view === "queue" ? `
        <div class="LightgardenTarget" data-role="target-seg" role="tablist">
          ${[["cnblogs", "iconPublish", "博客园"], ["hexo", "iconFileText", "Hexo"]].map(([key, icon, text]) => `
            <button type="button" role="tab" data-target="${key}"
                    class="LightgardenTarget__item${isHexo === (key === "hexo") ? " LightgardenTarget__item--on" : ""}">
              ${lgIcon(icon)}<span>${text}</span>
            </button>`).join("")}
        </div>` : ""}`;

      /* 选择器行:图标 + 名称 + 当前值 + 右箭头,点击再弹一层选择窗 */
      const picker = (role, icon, name, valueRole, valueText) => `
        <button type="button" class="LightgardenPicker__item" data-role="${role}">
          <span class="LightgardenPicker__icon">${lgIcon(icon)}</span>
          <span class="LightgardenPicker__body">
            <span class="LightgardenPicker__name">${escHtml(name)}</span>
            <span class="LightgardenPicker__value" data-role="${valueRole}">${escHtml(valueText)}</span>
          </span>
          ${lgIcon("iconRight", "LightgardenPicker__caret")}
        </button>`;

      /* —— 博客园那一套字段 —— */
      const cnblogsFields = `
          <div class="LightgardenField">
            <label class="LightgardenField__label">摘要(可选)</label>
            <textarea class="LightgardenTextarea" data-role="f-desc" rows="2"
                      placeholder="留空则由博客园自动生成">${escHtml(form.desc || "")}</textarea>
          </div>
          <div class="LightgardenField">
            <label class="LightgardenField__label">题图 URL(可选)</label>
            <input class="LightgardenInput" data-role="f-feature" value="${escHtml(form.featuredImage || "")}"
                   placeholder="博客园列表页展示的题图图片地址">
          </div>

          <div class="LightgardenField">
            <label class="LightgardenField__label">分类与标签</label>
            <div class="LightgardenPicker">
              ${picker("cat-open", "iconFolder", "个人分类", "cat-value", "未选择")}
              ${picker("coll-open", "iconBookmark", "合集", "coll-value", "未选择")}
              ${picker("tag-open", "iconTags", "标签", "tag-value", "未选择")}
            </div>
            <div class="LightgardenTokens" data-role="tag-tokens"></div>
          </div>

          <details class="LightgardenAdvBox">
            <summary class="LightgardenAdvBox__sum">${lgIcon("iconSettings")}<span>高级选项</span>${lgIcon("iconDown", "LightgardenAdvBox__caret")}</summary>
            <div class="LightgardenAdv">
              <div class="LightgardenAdv__grid">
                <label class="LightgardenCheck"><input type="checkbox" data-role="f-publish" ${form.publish !== false ? "checked" : ""}>发布</label>
                <label class="LightgardenCheck"><input type="checkbox" data-role="f-home" ${form.homeShow !== false ? "checked" : ""}>博客主页显示</label>
                <label class="LightgardenCheck"><input type="checkbox" data-role="f-comments" ${form.allowComments !== false ? "checked" : ""}>允许评论</label>
                <label class="LightgardenCheck"><input type="checkbox" data-role="f-rss" ${form.rss !== false ? "checked" : ""}>RSS 聚合</label>
                <label class="LightgardenCheck"><input type="checkbox" data-role="f-pin" ${form.pinned ? "checked" : ""}>置顶</label>
              </div>
              <div class="LightgardenField">
                <label class="LightgardenField__label">访问权限</label>
                <div class="LightgardenSeg" role="radiogroup">
                  <label class="LightgardenSeg__item${Number(form.perm) === 0 ? " LightgardenSeg__item--on" : ""}"><input type="radio" name="Lightgarden-perm" value="0" ${Number(form.perm) === 0 ? "checked" : ""}>公开</label>
                  <label class="LightgardenSeg__item${Number(form.perm) === 8 ? " LightgardenSeg__item--on" : ""}"><input type="radio" name="Lightgarden-perm" value="8" ${Number(form.perm) === 8 ? "checked" : ""}>仅登录用户</label>
                  <label class="LightgardenSeg__item${Number(form.perm) === 268435456 ? " LightgardenSeg__item--on" : ""}"><input type="radio" name="Lightgarden-perm" value="268435456" ${Number(form.perm) === 268435456 ? "checked" : ""}>只有我</label>
                </div>
              </div>
              <div class="LightgardenAdv__grid">
                <label class="LightgardenCheck"><input type="checkbox" data-role="f-upload-img" ${form.uploadImages !== false ? "checked" : ""}>上传本地图片到博客园</label>
                <label class="LightgardenCheck"><input type="checkbox" data-role="f-auto-tags" ${form.autoTags !== false ? "checked" : ""}>合并文档 #标签#</label>
              </div>
              <div class="LightgardenRow LightgardenRow--wrap LightgardenRow--tight">
                <input class="LightgardenInput LightgardenInput--pwd" type="password" data-role="f-pwd"
                       value="${escHtml(form.postPwd || "")}" placeholder="访问密码(仅「仅登录用户」以外可用)">
                <input class="LightgardenInput LightgardenInput--grow" data-role="f-entry" value="${escHtml(form.entryName || "")}"
                       placeholder="Slug 友好地址名:字母、数字、-、_">
              </div>
            </div>
          </details>`;

      /* —— Hexo 那一套字段 ——
         元信息不在这里重填:全部来自文档的「笔记属性」(缺的落到设置默认值),
         弹窗只做只读预览,并标出每一项是从哪来的。
         真正需要用户决定的只剩「放哪个子目录 / 叫什么文件名」。 */
      const imgModeLabel = (HEXO_IMG_MODES.find((m) => m.value === this.data.hexoImageMode) || HEXO_IMG_MODES[0]).label;
      const styleModeLabel = (HEXO_STYLE_MODES.find((m) => m.value === this.data.hexoStyleMode) || HEXO_STYLE_MODES[0]).label;
      /* 顺序按「点发布前的确认动线」排:
         要改的(标题 / 落点)在前,核对性的(笔记属性)在后 ——
         弹窗内容比可视区高,靠后的部分要滚一下才露出来 */
      const hexoFields = `
          <div class="LightgardenField">
            <label class="LightgardenField__label">保存位置</label>
            <div class="LightgardenRow LightgardenRow--tight LightgardenRow--wrap">
              <input class="LightgardenInput LightgardenInput--grow" data-role="f-hexo-dir" data-suggest="repodir"
                     value="${escHtml(form.hexoDir || "")}" placeholder="文章目录下的子目录,点开可挑仓库里已有的">
              <input class="LightgardenInput LightgardenInput--file" data-role="f-hexo-file"
                     value="${escHtml(form.hexoFileName || "")}" placeholder="文件名">
            </div>
            <div class="LightgardenField__hint" data-role="hexo-path"></div>
          </div>
          ${this._metaCardHtml()}
          <div class="LightgardenField">
            <label class="LightgardenCheck"><input type="checkbox" data-role="f-hexo-deploy" ${form.hexoDeploy !== false ? "checked" : ""}>写入后执行部署命令</label>
            <div class="LightgardenField__hint">图片处理:${escHtml(imgModeLabel)}(在设置里可改)</div>
            <div class="LightgardenField__hint">文字颜色与底色:${escHtml(styleModeLabel)}(在设置里可改)</div>
          </div>`;

      const body = `
        <div class="LightgardenForm">
          <div class="LightgardenForm__doc">
            <span class="LightgardenForm__docLabel">当前文档</span>
            <span class="LightgardenStatusBadge ${statusCls}"><span class="LightgardenStatusBadge__dot"></span>${escHtml(statusText)}</span>
          </div>
          <div class="LightgardenForm__docTitle">${escHtml(docLabel)}</div>
          ${targetSeg}
          <div data-role="mapping-status"></div>

          <div class="LightgardenField">
            <label class="LightgardenField__label">${isHexo ? "文章标题" : "博文标题"}</label>
            <input class="LightgardenInput" data-role="f-title" value="${escHtml(form.title || "")}"
                   placeholder="默认使用文档标题">
          </div>

          ${isHexo ? hexoFields : cnblogsFields}
        </div>`;

      /* 发布日志钉在弹窗底部,不跟 body 一起滚 ——
         两个平台的字段加起来都要滚动,日志跟着滚的话,点下发布根本看不到实时输出 */
      const dock = `
        <div class="LightgardenForm__logBox">
          <div class="LightgardenForm__logTitle">${lgIcon("iconFileText")}<span>发布日志</span></div>
          <div class="LightgardenLog" data-role="log"></div>
        </div>`;

      const submitText = isHexo
        ? (this.data.hexoMappings[docId] ? "更新到 Hexo" : "发布到 Hexo")
        : (rec ? "更新到博客园" : "发布到博客园");

      const foot = `
        <span class="LightgardenForm__footHint">${this._ui.lastUrl ? lgLink(this._ui.lastUrl, "查看刚发布的博文") : ""}</span>
        <span class="LightgardenRow__spring"></span>
        <button type="button" class="LightgardenBtn LightgardenBtn--ghost" data-role="modal-close">取消</button>
        <button type="button" class="LightgardenBtn LightgardenBtn--primary" data-role="do-publish">
          ${lgIcon(isHexo ? "iconFileText" : "iconSend")}${submitText}
        </button>`;

      this._openModal({
        title: isHexo ? "发布到 Hexo" : "发布到博客园",
        bodyHtml: body,
        dockHtml: dock,
        footHtml: foot,
        wide: true,
        onMount: (mask) => {
          this._ui.publishModal = mask;
          const q = (s) => mask.querySelector(s);

          /* 发布目标切换:点一下换一整套字段(见 _switchTarget) */
          mask.querySelectorAll("[data-target]").forEach((btn) => {
            btn.addEventListener("click", () => this._switchTarget(btn.dataset.target));
          });

          const openCat = q('[data-role="cat-open"]');
          if (openCat) openCat.addEventListener("click", () => this._openCatModal());
          const openColl = q('[data-role="coll-open"]');
          if (openColl) openColl.addEventListener("click", () => this._openCollModal());
          const openTag = q('[data-role="tag-open"]');
          if (openTag) openTag.addEventListener("click", () => this._openTagModal());
          /* 访问权限分段控件:点击 radio 后更新高亮 */
          const syncPerm = () => {
            mask.querySelectorAll(".LightgardenSeg__item").forEach((it) => it.classList.remove("LightgardenSeg__item--on"));
            const on = mask.querySelector('input[name="Lightgarden-perm"]:checked');
            if (on) on.closest(".LightgardenSeg__item").classList.add("LightgardenSeg__item--on");
          };
          mask.querySelectorAll('input[name="Lightgarden-perm"]').forEach((r) => r.addEventListener("change", syncPerm));

          /* Hexo:保存位置 / 文件名一改,下面那行「将写入 …」跟着走;
             笔记属性那张卡上的值也都是可编辑的 */
          if (isHexo) this._wireMetaCard(mask);
          ["f-hexo-dir", "f-hexo-file"].forEach((role) => {
            const el = q(`[data-role="${role}"]`);
            if (!el) return;
            el.addEventListener("input", () => {
              this._ui.form[role === "f-hexo-dir" ? "hexoDir" : "hexoFileName"] = el.value;
              this._paintHexoPath();
            });
          });

          const pub = q('[data-role="do-publish"]');
          if (pub) pub.addEventListener("click", () => this._publish());
        },
        onClose: () => { this._ui.publishModal = null; },
      });

      this._renderTagTokens();
      this._paintCats();
      this._paintColls();
      this._paintMappingStatus();
      this._paintHexoPath();
      this._paintLogs();
      if (!isHexo) {
        this._ensureTaxonomy();
        /* 触发远程拉取后重绘一次:此时 catsLoading/collsLoading 已置真,
           分类/合集会显示「加载中…」而非误报「暂无分类」,数据回来后再由各 finally 重绘 */
        this._paintCats();
        this._paintColls();
      }
    }

    /* 切换发布目标:先把当前表单收进内存,再重建弹窗 —— 已填的内容不会丢,
       两个平台各自的字段也只在需要时出现 */
    _switchTarget(target) {
      if (target !== "hexo" && target !== "cnblogs") return;
      if (this._ui.target === target) return;
      this._collectPublishForm();
      this._ui.target = target;
      this.data.lastTarget = target;
      if (target === "hexo") this._applyHexoDefaults(false);
      this.saveDataSoon();
      this._openPublishModal();
    }

    /* 某篇文档在指定平台上的发布记录(没有就是 null) */
    _recordOf(docId, plat) {
      if (!docId) return null;
      const src = plat === "hexo" ? this.data.hexoMappings : this.data.mappings;
      return (src && src[docId]) || null;
    }

    /* 某篇文档的全部发布记录 [{ plat, m }] —— 统计卡与「本地关联」把两条通道合起来看 */
    _recordsOf(docId) {
      const out = [];
      const c = this.data.mappings[docId];
      if (c) out.push({ plat: "cnblogs", m: c });
      const h = this.data.hexoMappings[docId];
      if (h) out.push({ plat: "hexo", m: h });
      return out;
    }

    /* 两条通道合并后的全部记录 [{ docId, plat, m }]:
       统计卡、「本地关联」表都基于它,免得 Hexo 发过的文章在统计里看不见 */
    _allRecords() {
      const out = [];
      Object.keys(this.data.mappings || {}).forEach((docId) => {
        const m = this.data.mappings[docId];
        if (m) out.push({ docId: docId, plat: "cnblogs", m: m });
      });
      Object.keys(this.data.hexoMappings || {}).forEach((docId) => {
        const m = this.data.hexoMappings[docId];
        if (m) out.push({ docId: docId, plat: "hexo", m: m });
      });
      return out;
    }

    /* 在资源管理器里定位博客仓库里的那个文件(只有桌面端做得到) */
    _revealFile(rel) {
      const env = hexoNodeEnv();
      const root = String(this.data.hexoRoot || "").trim();
      if (!env || !root || !rel) {
        showMessage(`${NAME}:当前环境打不开文件夹`, "error");
        return;
      }
      try {
        const abs = joinPath(env.path, root, rel).replace(/\//g, "\\");
        env.cp.exec(`explorer.exe /select,"${abs}"`, { windowsHide: true });
      } catch (e) {
        showMessage(`${NAME}:打开失败 —— ${errText(e)}`, "error");
      }
    }

    /* —— 「这篇不带」的常驻属性 ——
       在发布弹窗的笔记属性里点「移除」,意思是**这篇文档不要它**;
       设置里那条常驻属性照旧保留,别的文章照样带。
       名单存在 data.fixedAttrSkips = { docId: ["study", ...] },
       卡片底部会给一条「恢复」,点一下这篇又带上它了。 */
    _fixedSkips(docId) {
      if (!this.data.fixedAttrSkips || typeof this.data.fixedAttrSkips !== "object") {
        this.data.fixedAttrSkips = {};
      }
      const id = String(docId || this._ui.selectedDocId || this._ui.docAttrsId || "");
      if (!id) return [];
      const map = this.data.fixedAttrSkips;
      if (!Array.isArray(map[id])) map[id] = [];
      return map[id];
    }

    _skipFixedAttr(docId, key, skip) {
      const list = this._fixedSkips(docId);
      const low = String(key || "").trim().replace(/^custom-/, "").toLowerCase();
      if (!low) return;
      const at = list.indexOf(low);
      if (skip && at < 0) list.push(low);
      if (!skip && at >= 0) list.splice(at, 1);
      this._flushSave();
    }

    /* Hexo front-matter 的最终取值。
       规则:元信息就是文档「笔记属性」那一份 —— date / tags / categories / cover
       以及用户自己加的任何属性(abbrlink…)都只认文档;唯一例外是 author,
       文档里没写就用设置里的默认作者(每篇都一样,没必要逐篇填一遍)。
       设置里的「常驻属性」是每篇都带的兜底:文档自己也写了同名属性时,以文档为准。 */
    _hexoMeta() {
      const a = this._ui.docAttrs || {};
      const form = this._ui.form || {};
      const pick = (attrVal, fallback, fromLabel) => attrVal
        ? { v: attrVal, from: "文档属性" }
        : (fallback ? { v: fallback, from: fromLabel } : { v: "", from: "" });
      /* 文档自己加的属性 = 块属性里的 custom-* + 插件侧保管的(思源存不下的名字) */
      const blockExtras = a.extras || [];
      const localExtras = a.localExtras || [];
      const docExtras = blockExtras.concat(localExtras);
      /* 总开关关掉 = 常驻属性这一整块不参与(front-matter 不写、卡片里也不显示) */
      const fixedAll = this.data.hexoFixedAttrsOn === false ? [] : fixedAttrRows(this.data);
      const docKeys = new Set(docExtras.map((x) => String(x.key).toLowerCase()));
      /* 这篇文档单独「不要」的那几条(在弹窗里点移除留下的) */
      const skips = (this.data.hexoFixedAttrsOn === false ? [] : this._fixedSkips())
        .map((k) => String(k).toLowerCase());
      /* fixed:卡片上要显示的行(值可以是空的,显示成「没有值」)
         fixedWritten:真正会写进 front-matter 的那些(空值不写) */
      const fixed = fixedAll.filter((x) => !docKeys.has(x.key.toLowerCase()) && skips.indexOf(x.key.toLowerCase()) < 0);
      const fixedWritten = fixed.filter((x) => x.value);
      /* date 没写在文档属性里时,别再拿「现在」顶上:那等于每点一次发布
         就把文章的创建时间改成今天。沿用首次发布的时间(见 _firstPublishDate),
         首次发布才用当下时间 —— 那一次也就是它的创建时间 */
      const firstDate = this._firstPublishDate();
      return {
        title: { v: String(form.title || a.title || "").trim(), from: "文档标题" },
        date: pick(a.date, firstDate || fmtYmdHms(new Date()), firstDate ? "首次发布" : "当前时间"),
        author: pick(a.author, String(this.data.hexoAuthor || "").trim(), "设置默认"),
        /* 标签:属性里写了 custom-tags 就用它,否则用文档里的 #标签# */
        tags: pick(a.tags, (form.docTags || []).join(", "), "文档 #标签#"),
        categories: pick(a.categories, "", ""),
        cover: pick(a.cover, "", ""),
        /* docExtras:块属性里的;localExtras:插件侧保管的;
           fixed:设置里的常驻(已被文档同名属性挤掉的不在这里) */
        docExtras: blockExtras,
        localExtras: localExtras,
        fixed: fixed,
        fixedWritten: fixedWritten,
        extras: docExtras.concat(fixedWritten),
      };
    }

    /* 这篇文章的「首次发布时间」。
       优先级:目标 .md 里已经写着的 date > 本插件上一次发布记下的 date > 空。
       「文件优先」是有意的:文章现在写着什么日期就用什么 ——
       你手动改过 .md 里的 date,重新发布不会把它改回去。
       文件不存在(改了落点 / 被删了)时用记录里存的那份兜底;
       两样都没有才是真的第一次发,调用方用当下时间。 */
    _firstPublishDate() {
      const docId = this._ui.selectedDocId;
      const rec = (docId && this.data.hexoMappings && this.data.hexoMappings[docId]) || null;
      if (String(this.data.hexoRoot || "").trim()) {
        try {
          const fromFile = readFrontMatterDate(this._hexoTargetPath().abs);
          if (fromFile) return fromFile;
        } catch (e) { /* 读不到就往下走记录 */ }
      }
      if (rec && rec.date) return String(rec.date).trim();
      return "";
    }

    /* 「笔记属性」那张卡:把文档属性直接摊开,而且**就地可改** ——
       每个值都是输入框,改完写回文档属性(思源右侧那块面板也跟着变);
       底部还能「添加属性」,想加 abbrlink 这类字段直接在这儿加。 */
    _metaCardHtml() {
      const meta = this._hexoMeta();
      /* 行序照思源那块面板来:author → 常驻属性 → 自己加的属性 → date → tags → categories → cover。
         行首图标:自定义属性用三条横线(iconMenu)、标签行用 iconTag ——
         这个图标集里的 iconAttr 是几个菱形,不是面板上那个 */
      const rows = [
        /* title 是文档标题:上面那个「文章标题」输入框和这一行是同一份数据,改哪边都同步。
           它不走 data-meta-attr(那不是 custom-* 属性),用 data-meta-title 单独标 */
        { key: "title", icon: "iconFile", attr: "__title", m: { v: this._ui.form.title || "" } },
        { key: "author", icon: "iconMenu", attr: "custom-author", m: meta.author },
      ]
        /* 常驻属性(来自 Hexo 设置):值就是设置里那个,改了只对当前文档生效 */
        .concat(meta.fixed.map((ex) => ({
          key: ex.key, icon: "iconMenu", attr: `custom-${ex.key}`, fixed: true, m: { v: ex.value },
        })))
        .concat(meta.docExtras.map((ex) => ({
          key: ex.key, icon: "iconMenu", attr: `custom-${ex.key}`, m: { v: ex.value },
        })))
        /* 思源存不下的名字(swiper_index 这种带下划线的):插件替它保管,标一枚「插件」 */
        .concat((meta.localExtras || []).map((ex) => ({
          key: ex.key, icon: "iconMenu", attr: `custom-${ex.key}`, local: true, m: { v: ex.value },
        })))
        .concat([
          /* date 加一句说明:不然「重发之后这里还是旧时间」会让人以为是 bug */
          { key: "date", icon: "iconMenu", attr: "custom-date", m: meta.date,
            tip: "date 是文章的创建时间:重新发布会沿用第一次发布的时间,不会被刷成今天;想改就直接改这里" },
          { key: "tags", icon: "iconTag", attr: "custom-tags", m: meta.tags, suggest: "tags" },
          { key: "categories", icon: "iconMenu", attr: "custom-categories", m: meta.categories, suggest: "categories" },
          /* cover 多一枚「选图」按钮(见 _coverPickHtml):选张本地图就能传上图床,地址自动填进来 */
          { key: "cover", icon: "iconMenu", attr: "custom-cover", m: meta.cover, cover: true },
        ]);
      /* 这篇文档单独去掉的那几条常驻属性:给一条「恢复」,不然就没地方改回来了 */
      const skippedRows = this.data.hexoFixedAttrsOn === false
        ? []
        : fixedAttrRows(this.data).filter((x) => this._fixedSkips().indexOf(x.key.toLowerCase()) >= 0);
      return `
          <div class="LightgardenField" data-role="meta-card">
            <label class="LightgardenField__label">笔记属性</label>
            <div class="LightgardenMeta">
              ${this._ui.docAttrsStale ? `
              <div class="LightgardenMeta__stale">
                ${lgIcon("iconTriangleAlert")}
                <span>这次没从思源读到这篇文档的属性(内核没回话),下面可能是旧的或空的 —— 点右边重读一次更稳妥。</span>
                <button type="button" class="LightgardenMeta__staleBtn" data-role="meta-reload">重读</button>
              </div>` : ""}
              ${rows.map((r) => `
                <div class="LightgardenMeta__row${r.fixed || r.local ? " LightgardenMeta__row--tagged" : ""}${r.cover ? " LightgardenMeta__row--cover" : ""}">
                  <span class="LightgardenMeta__icon">${lgIcon(r.icon)}</span>
                  <span class="LightgardenMeta__key">${escHtml(r.key)}</span>
                  <input class="LightgardenMeta__input" type="text" spellcheck="false" autocomplete="off"
                         ${r.attr === "__title" ? 'data-meta-title="1"' : `data-meta-attr="${escHtml(r.attr)}"`}
                         ${r.fixed ? 'data-meta-fixed="1"' : ""}${r.local ? ' data-meta-local="1"' : ""}
                         ${r.suggest ? `data-suggest="${escHtml(r.suggest)}"` : ""}
                         data-orig="${escHtml(r.m.v || "")}"
                         value="${escHtml(r.m.v || "")}" placeholder="${r.attr === "__title" ? "文章标题" : "没有值"}"
                         ${r.tip ? `title="${escHtml(r.tip)}"` : ""}>
                  ${r.cover ? this._coverPickHtml(r.m.v) : ""}
                  <button type="button" class="LightgardenMeta__more" data-role="meta-more" title="更多操作">${lgIcon("iconMore")}</button>
                  ${r.fixed ? `<span class="LightgardenMeta__badge" title="来自「Hexo 博客 → 常驻属性」,每篇都会带上;在这里改只对这篇生效">常驻</span>` : ""}
                  ${r.local ? `<span class="LightgardenMeta__badge LightgardenMeta__badge--local" title="思源不允许属性名带下划线 / 大写 / 中文,这条由插件保管,思源的属性面板里看不到;发布时会原样写进 front-matter">插件</span>` : ""}
                </div>`).join("")}
              ${skippedRows.length ? `
              <div class="LightgardenMeta__skipped">
                <span>这篇不带:${skippedRows.map((x) => escHtml(x.key)).join(" / ")}</span>
                ${skippedRows.map((x) => `<button type="button" class="LightgardenMeta__restore"
                        data-role="meta-restore" data-key="${escHtml(x.key)}">恢复「${escHtml(x.key)}」</button>`).join("")}
              </div>` : ""}
              <div class="LightgardenMeta__add" data-role="meta-add">
                ${lgIcon("iconAdd")}<span>添加属性</span>
              </div>
            </div>
            <div class="LightgardenField__hint">
              值可以直接改,改完写回文档的「笔记属性」,思源那边的属性面板也会同步。
              ${meta.fixed.length ? "带「常驻」的行来自插件设置,每篇都会带上。" : ""}
              cover 行尾的图片按钮${this._coverHintWord()}(直接把图拖到那一行也行),地址自动填进 cover。
            </div>
          </div>`;
    }

    /* 封面按钮把图送去哪儿 —— 提示文案跟着「本地图片处理」那条设置走,
       别嘴上说传图床、实际却复制进了仓库 */
    _coverHintWord() {
      const mode = String(this.data.hexoImageMode || "").trim();
      if (mode === "repo") return "会把图复制进博客仓库";
      if (mode === "cnblogs" && this._hasMetaAuth()) return "会把图传到博客园图床";
      return "能把本地图传上图床";
    }

    /* cover 行尾那枚「选图」按钮:还没有封面时是一枚淡图的图标;
       已经有封面时按钮本身就是缩略图 —— 点一下都知道是「换这张」。
       缩略图加载失败(地址写错 / 图床挂了)由 _wireMetaCard 摘掉,
       按钮回到图标形态,不至于顶一个碎图在那儿 */
    _coverPickHtml(url) {
      const u = String(url || "").trim();
      /* 只有看着像图片地址的才当缩略图;空值、带空格的怪地址一律显示图标 */
      const thumb = !!u && !/\s/.test(u) && !/^file:/i.test(u);
      return `<button type="button" class="LightgardenMeta__cover${thumb ? " LightgardenMeta__cover--set" : ""}"
                data-role="meta-cover" title="${thumb ? "更换封面图(上传到图床)" : "上传封面图(上传到图床)"}">
                <span class="LightgardenMeta__coverIcon">${lgIcon("iconImage")}</span>
                ${thumb ? `<img class="LightgardenMeta__coverImg" src="${escHtml(u)}" alt="">` : ""}
              </button>`;
    }

    /* 笔记属性卡的接线:每条值的输入框 + 底部「添加属性」 + 整行右键菜单 */
    _wireMetaCard(mask) {
      if (!mask) return;
      /* 读属性失败那条提示上的「重读」:手动再问内核要一次 */
      const reload = mask.querySelector('[data-role="meta-reload"]');
      if (reload) {
        reload.addEventListener("click", async (e) => {
          e.preventDefault();
          e.stopPropagation();
          reload.disabled = true;
          reload.textContent = "重读中…";
          try {
            await this._ensureDocAttrs(this._ui.selectedDocId, true);
          } catch (err) { /* 读不到下面照样重画,提示还在 */ }
          if (this._ui.docAttrsStale) {
            showMessage(`${NAME}:还是没读到笔记属性,稍等一下再点一次「重读」`);
          }
          this._repaintMetaCard();
        });
      }
      /* cover 行尾的选图按钮:点一下开系统文件框,选完立刻上传 */
      const pickCover = mask.querySelector('[data-role="meta-cover"]');
      if (pickCover) {
        const img = pickCover.querySelector(".LightgardenMeta__coverImg");
        if (img) {
          img.addEventListener("error", () => {
            img.remove();
            pickCover.classList.remove("LightgardenMeta__cover--set");
          });
        }
        pickCover.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          this._pickCoverImage(pickCover);
        });
        /* 拖一张图到 cover 那一行上也能传:选图框和拖拽两条路都通。
           行上要 preventDefault,不然思源会把这次拖拽当成往编辑器里插图 */
        const coverRow = pickCover.closest(".LightgardenMeta__row");
        if (coverRow) {
          const hasFiles = (e) => {
            const dt = e.dataTransfer;
            if (!dt) return false;
            if (dt.files && dt.files.length) return true;
            return !!(dt.types && Array.prototype.indexOf.call(dt.types, "Files") >= 0);
          };
          const unlit = () => coverRow.classList.remove("LightgardenMeta__row--drop");
          coverRow.addEventListener("dragover", (e) => {
            if (!hasFiles(e)) return;
            e.preventDefault();
            e.stopPropagation();
            try { e.dataTransfer.dropEffect = "copy"; } catch (err) { /* 老内核只读 */ }
            coverRow.classList.add("LightgardenMeta__row--drop");
          });
          coverRow.addEventListener("dragleave", unlit);
          coverRow.addEventListener("dragend", unlit);
          coverRow.addEventListener("drop", (e) => {
            if (!hasFiles(e)) return;
            e.preventDefault();
            e.stopPropagation();
            unlit();
            const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
            if (!f) return;
            if (f.type && !/^image\//.test(f.type)) {
              showMessage(`${NAME}:只能拖图片进来(这张是 ${f.type})`, "error");
              return;
            }
            this._uploadCoverImage(f, pickCover);
          });
        }
      }
      mask.querySelectorAll("[data-meta-attr]").forEach((input) => {
        input.addEventListener("change", () => this._commitMetaAttr(input));
        input.addEventListener("keydown", (e) => {
          /* 候选浮层开着时,Enter / Esc 归浮层用(选中 / 收起),
             不然这里会先把输入框 blur 掉,列表跟着一起没了 */
          const s = this._ui.suggest;
          if (s && s.inputEl === input) return;
          if (e.key === "Enter") { e.preventDefault(); input.blur(); }
          if (e.key === "Escape") { input.value = input.dataset.orig || ""; input.blur(); }
        });
      });
      /* 卡片里的 title 与上面那个「文章标题」是同一份数据 —— 改哪边都同步另一边。
         title 不是 custom-* 属性,不走 saveDocAttr(那会去改思源文档的真实标题),
         只写回发布用的表单值 */
      const titleInput = mask.querySelector("[data-meta-title]");
      if (titleInput) {
        titleInput.addEventListener("input", () => {
          this._ui.form.title = titleInput.value;
          const head = mask.querySelector('[data-role="f-title"]');
          if (head) head.value = titleInput.value;
        });
        titleInput.addEventListener("change", () => {
          const v = titleInput.value.trim();
          titleInput.value = v;
          this._ui.form.title = v;
          const head = mask.querySelector('[data-role="f-title"]');
          if (head) head.value = v;
        });
        titleInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter") { e.preventDefault(); titleInput.blur(); }
        });
      }
      const headTitle = mask.querySelector('[data-role="f-title"]');
      if (headTitle && !headTitle.dataset.metaLinked) {
        /* 只绑一次:卡片会被 _repaintMetaCard 反复重建,标题框不重建 */
        headTitle.dataset.metaLinked = "1";
        headTitle.addEventListener("input", () => {
          const t = mask.querySelector("[data-meta-title]");
          if (t) t.value = headTitle.value;
          this._ui.form.title = headTitle.value;
        });
      }
      /* 标签 / 分类:点进去就弹已有值的候选,省得每次手打。
         blur 那条得记住「是谁开的」:候选层可能在 150ms 内被换成了另一个输入框的,
         直接调 _closeSuggest() 会把新开的那个也一起收掉 —— 这就是
         「点一下有、点一下又收回」的根儿 */
      mask.querySelectorAll("[data-suggest]").forEach((input) => {
        input.addEventListener("focus", () => { this._openSuggest(input); });
        /* 已经聚焦时再点一下不会再触发 focus(按 Esc 收起后想再打开就是这种情况),
           所以点击也补一次「没开就开」 */
        input.addEventListener("click", () => this._focusSuggestInput(input));
        input.addEventListener("blur", () => {
          const mine = this._ui.suggest;
          if (!mine || mine.inputEl !== input) return;
          setTimeout(() => {
            if (this._ui.suggest === mine) this._closeSuggest();
          }, 150);
        });
      });
      /* 右键绑在整行上:图标、键名、值上点右键都出菜单(和思源那块面板一样);
         行尾那个「···」是给不想记右键的人准备的显式入口,点它出同一个菜单 */
      mask.querySelectorAll(".LightgardenMeta__row").forEach((row) => {
        const input = row.querySelector("[data-meta-attr]");
        const anyInput = input || row.querySelector("[data-meta-title]");
        if (input) {
          row.addEventListener("contextmenu", (e) => {
            e.preventDefault();
            this._openMetaMenu(e, input);
          });
        }
        if (!anyInput) return;
        /* 点行内任意位置(图标 / 键名 / 值右边那片空白)都当点进输入框 ——
           与思源属性面板的习惯一致,也省得瞄着那条细输入框点 */
        row.addEventListener("mousedown", (e) => {
          if (e.button !== 0) return;                 /* 右键交给 contextmenu */
          if (e.target === anyInput) return;          /* 输入框自己也交给它自己 */
          if (e.target.closest("button")) return;     /* 行尾「···」有它自己的活 */
          e.preventDefault();                         /* 别把行当成可以拖选文字的区域 */
          this._focusSuggestInput(anyInput);
        });
      });
      mask.querySelectorAll('[data-role="meta-more"]').forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const row = btn.closest(".LightgardenMeta__row");
          const input = row && row.querySelector("[data-meta-attr]");
          if (input) this._openMetaMenu(e, input); /* 传事件而不是元素:菜单要跟着指针走 */
        });
      });
      const addBtn = mask.querySelector('[data-role="meta-add"]');
      if (addBtn) addBtn.addEventListener("click", () => this._openMetaAddRow(addBtn));
      /* 卡片底部「这篇不带 xxx」后面那个「恢复」 */
      mask.querySelectorAll('[data-role="meta-restore"]').forEach((btn) => {
        btn.addEventListener("click", async () => {
          const docId = this._ui.selectedDocId;
          const key = btn.getAttribute("data-key");
          this._skipFixedAttr(docId, key, false);
          this._log(`这篇文档又带上了常驻属性:${key}`, "ok");
          try {
            await this._ensureDocAttrs(docId, true);
          } catch (e) { /* 重读失败也照样重画,值还在内存里 */ }
          this._repaintMetaCard();
        });
      });
    }

    /* 选封面图:走系统文件选择框。
       <input type=file> 在 Electron 渲染进程里弹的就是原生对话框 ——
       不用自己拼一个路径输入框,也不怕路径里带空格 / 中文。
       选完立刻上传,拿到地址直接写进 cover 属性:用户不用再去 PicGo 里
       手动传一遍、再复制地址回来贴 */
    _pickCoverImage(btn) {
      if (!hexoNodeEnv()) {
        showMessage(`${NAME}:${errText(hexoEnvError())}`, "error");
        return;
      }
      if (!this._ui.selectedDocId) {
        showMessage(`${NAME}:先选一篇要发布的文档`, "error");
        return;
      }
      /* 用户点「取消」不会触发 change,那个 input 就留在 body 里了(看不见也摸不着),
         所以每次开框前先清掉上一次的 */
      document.querySelectorAll('input[data-role="qy-cover-file"]').forEach((el) => {
        try { el.remove(); } catch (e) { /* 已经不在了 */ }
      });
      const input = document.createElement("input");
      input.type = "file";
      input.setAttribute("data-role", "qy-cover-file");
      input.accept = "image/*";
      input.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0";
      input.addEventListener("change", () => {
        const f = input.files && input.files[0];
        try { input.remove(); } catch (e) { /* 忽略 */ }
        if (f) this._uploadCoverImage(f, btn);
      });
      document.body.appendChild(input);
      try { input.click(); } catch (e) {
        try { input.remove(); } catch (e2) { /* 忽略 */ }
      }
    }

    /* 上传封面 → 写回 cover 属性。
       整个过程不弹别的窗口:按钮自己转圈,日志区跟着打一行;
       传完重画这张卡,缩略图与 data-orig 一起换成新地址 —— 发布时
       _hexoMeta 从刚重读的属性里取 cover,front-matter 那一行就是图床地址了 */
    async _uploadCoverImage(file, btn) {
      const docId = this._ui.selectedDocId;
      if (!docId) return;
      /* 文件框里手打一个非图片文件名也能选进来 —— 先挡一下,别把 pdf 传成封面 */
      if (file.type && !/^image\//.test(file.type)) {
        showMessage(`${NAME}:封面得是图片(这个是 ${file.type})`, "error");
        return;
      }
      const kb = Math.max(1, Math.round(Number(file.size || 0) / 1024));
      this._log(`正在上传封面图:${file.name || "封面"}(${kb} KB)`);
      if (btn) {
        btn.disabled = true;
        btn.classList.add("LightgardenMeta__cover--busy");
        btn.innerHTML = `<span class="LightgardenSpinner LightgardenSpinner--btn"></span>`;
      }
      try {
        const image = await readPickedImageFile(file);
        const url = await uploadCoverImage(this, image, (msg, cls) => this._log(msg, cls));
        await this._saveAttrValue(docId, "custom-cover", url);
        this._noteAttrInCache(docId, "custom-cover", url);
        await this._ensureDocAttrs(docId, true);
        this._log(`封面已填进笔记属性 cover:${url}`, "ok");
        showMessage(`${NAME}:封面图已上传,地址已填进 cover`);
      } catch (e) {
        this._log(`封面图上传失败:${errText(e)}`, "err");
        showMessage(`${NAME}:封面图上传失败 —— ${errText(e)}`, "error");
      }
      /* 成功失败都重画:成功后要换成新缩略图 / 新 data-orig,
         失败后要把转圈还原成原来的图标 */
      this._repaintMetaCard();
    }

    /* —— 候选浮层的「隐藏名单」——
       用户点条目右侧的 × 把不想要的记忆移走;这里只存名字,
       不碰文档属性 / 磁盘上的文件夹,所以误删了在点「管理」里恢复就行。 */
    _suggestHidden(kind) {
      const map = this.data.suggestHidden || (this.data.suggestHidden = {});
      if (!Array.isArray(map[kind])) map[kind] = [];
      return map[kind];
    }

    _hideSuggest(kind, value) {
      const v = String(value || "").trim();
      if (!v) return;
      const list = this._suggestHidden(kind);
      if (!list.includes(v)) list.push(v);
      this._flushSave();
    }

    _unhideSuggest(kind, value) {
      const v = String(value || "").trim();
      if (!v) return;
      const list = this._suggestHidden(kind);
      const at = list.indexOf(v);
      if (at >= 0) list.splice(at, 1);
      this._flushSave();
    }

    /* 标签候选:思源里所有的 #标签#,从 blocks.tag 里拆出来 */
    async _loadTagPool() {
      if (Array.isArray(this._ui.tagPool)) return this._ui.tagPool;
      const set = new Set();
      const rows = await sqlQuery("SELECT tag FROM blocks WHERE tag <> '' LIMIT 3000").catch(() => []);
      (rows || []).forEach((r) => {
        String((r && r.tag) || "").split(/\s+/).forEach((t) => {
          const v = t.replace(/^#+|#+$/g, "").trim();
          if (v) set.add(v);
        });
      });
      /* 以前写进 front-matter 的标签也算历史值:有些文档只在「笔记属性」里
         写 tags,正文里一个 #标签# 都没打,光扫 blocks.tag 会漏掉它们 */
      const attrs = await sqlQuery(
        "SELECT value FROM attributes WHERE name IN ('custom-tags', 'tags') LIMIT 500"
      ).catch(() => []);
      (attrs || []).forEach((r) => {
        String((r && r.value) || "").split(/[,，]/).forEach((t) => {
          const v = t.trim();
          if (v) set.add(v);
        });
      });
      this._ui.tagPool = [...set].sort((a, b) => a.localeCompare(b, "zh"));
      return this._ui.tagPool;
    }

    /* 分类候选。两个平台的分类体系完全不相干,不能混:
       · 发博客园 —— 博客园的个人分类(服务端拉的)+ 以前填过的
       · 发 Hexo  —— 只用「以前填过的」和文档属性里的值,
         绝不掺博客园那套(否则 Hexo 的分类候选里会出现一堆博客园分类)
       后两路(data.catCache 与文档的 custom-categories)是用户自己的数据,两边共用。
       注意博客园返回的字段是 title / categoryName,不是 name ——
       只认 name 会让这一列永远是空的 */
    async _loadCatPool() {
      const set = new Set();
      if (this._ui.target !== "hexo") {
        (this._ui.cats || []).forEach((c) => {
          const v = c && (c.title || c.categoryName || c.name);
          if (v) set.add(String(v));
        });
      }
      Object.keys(this.data.catCache || {}).forEach((k) => { if (k) set.add(k); });
      const rows = await sqlQuery("SELECT value FROM attributes WHERE name = 'custom-categories' LIMIT 500").catch(() => []);
      (rows || []).forEach((r) => {
        String((r && r.value) || "").split(/[,，]/).forEach((t) => {
          const v = t.trim();
          if (v) set.add(v);
        });
      });
      return [...set].sort((a, b) => a.localeCompare(b, "zh"));
    }

    /* 博客仓库 source/_posts 下已有的文件夹(最多往下翻三层)——
       「保存位置」那个输入框可以直接从里面挑,省得每次手打;手写也照样支持 */
    _scanRepoDirs() {
      const env = hexoNodeEnv();
      if (!env) return [];
      const root = String(this.data.hexoRoot || "").trim();
      if (!root) return [];
      const sub = String(this.data.hexoSubdir || HEXO_DEFAULTS.hexoSubdir).replace(/\\/g, "/");
      const base = joinPath(env.path, root, sub);
      if (!env.fs.existsSync(base)) return [];
      const out = [];
      const walk = (dir, rel, depth) => {
        if (depth > 3 || out.length > 400) return;
        let items = [];
        try {
          items = env.fs.readdirSync(dir, { withFileTypes: true });
        } catch (e) {
          return;
        }
        (items || []).forEach((it) => {
          if (!it || typeof it.isDirectory !== "function" || !it.isDirectory()) return;
          const name = String(it.name || "");
          if (!name || name.charAt(0) === ".") return;
          const r = rel ? rel + "/" + name : name;
          out.push(r);
          walk(joinPath(env.path, dir, name), r, depth + 1);
        });
      };
      walk(base, "", 1);
      return out.sort((a, b) => a.localeCompare(b, "zh"));
    }

    /* 「点这一格就该看候选」的统一入口:没聚焦就先聚焦(focus 事件会去开浮层),
       已经聚焦但浮层不在(按 Esc 收起过)就再开一次 */
    _focusSuggestInput(input) {
      if (!input) return;
      if (document.activeElement !== input) { input.focus(); return; }
      const s = this._ui.suggest;
      if (!s || s.inputEl !== input) this._openSuggest(input);
    }

    /* 标签 / 分类 / 仓库目录的候选浮层:点输入框(或整行)就弹出来,边打边过滤,
       点一项填进去;条目右侧的 × 把不想要的记忆移走,底部「管理」里能逐项恢复。
       隐藏名单存在 data.suggestHidden —— 只挡候选,不动文档属性,
       更不会删掉仓库里真实存在的文件夹。
       挂在 body 上、用 fixed 定位 —— 卡片所在的滚动容器会把浮层裁掉。
       四处讲究:
       1) 先把空壳挂出来再去读候选池:池子要过一趟 SQL(几十到几百毫秒),
          按老写法这期间界面上什么都没有,看着就像「点了没反应」;
       2) 读池子期间用户可能又点了别的输入框,回来要认一下还是不是自己那一轮,
          否则会把后来的那个浮层的内容写串;
       3) 下方放不下就往上翻 —— 笔记属性卡在弹窗靠底部的位置,不然列表会掉到窗口外;
       4) 点 × 只就地重画列表、不收起浮层,方便一次清掉好几条 */
    async _openSuggest(input) {
      const kind = input.getAttribute("data-suggest");
      if (!kind) return;
      this._closeSuggest();
      /* 标签 / 分类是多值(逗号分隔,选一项就追加);仓库目录是单值(选一项就替换) */
      const multi = kind === "tags" || kind === "categories";

      const box = document.createElement("div");
      box.className = "LightgardenSuggest";
      box.innerHTML = `<div class="LightgardenSuggest__empty">正在读取…</div>`;
      document.body.appendChild(box);
      /* 这一轮的凭据:异步回来时靠它判断自己有没有被顶掉 */
      const round = { box: box, inputEl: input };
      this._ui.suggest = round;

      const put = () => {
        const r = input.getBoundingClientRect();
        const gap = 4;
        const h = box.offsetHeight || 0;
        const below = window.innerHeight - r.bottom - gap;
        box.style.left = Math.round(r.left) + "px";
        box.style.minWidth = Math.round(r.width) + "px";
        if (h > below && (r.top - gap) > below) {
          box.style.top = "auto";
          box.style.bottom = Math.round(window.innerHeight - r.top + gap) + "px";
        } else {
          box.style.bottom = "auto";
          box.style.top = Math.round(r.bottom + gap) + "px";
        }
      };
      round.put = put;
      put();

      let pool = [];
      try {
        pool = kind === "tags" ? await this._loadTagPool()
          : kind === "categories" ? await this._loadCatPool()
          : this._scanRepoDirs();
      } catch (e) {
        pool = [];
      }
      /* 这一轮已经被后来的一次点击顶掉,或者卡片被重绘了 —— 什么都别做 */
      if (this._ui.suggest !== round) return;
      if (!input.isConnected) { this._closeSuggest(); return; }

      /* 只拿最后一个片段来过滤:值可能是「WPF, 示例标签」这种多值,
         拿整串去匹配只会把候选全滤掉;一打开先列全部,开始打字才收 */
      const lastSeg = (v) => String(v || "").split(/[,，]/).pop().trim();
      const chosen = () => String(input.value || "").split(/[,，]/).map((x) => x.trim()).filter(Boolean);
      const items = () => Array.from(box.querySelectorAll(".LightgardenSuggest__item"));
      let active = -1;
      /* 展开「已隐藏」那一栏的状态:一轮浮层内保持,删 / 恢复都就地重画。
         filterKw 记住这一轮浮层「正在按什么词过滤」:删完一条要照原样重画,
         不能拿输入框里的值重新推 —— 输入框里已经填了「随记」时,
         那样会把列表突然缩成只剩「随记」一条。边打字时才由 onInput 更新它 */
      let showHidden = false;
      let filterKw = "";
      const render = (kw) => {
        filterKw = String(kw || "");
        const k = filterKw.toLowerCase();
        const cur = multi ? chosen() : [];
        const hidden = this._suggestHidden(kind).slice();
        const visible = pool.filter((t) => !hidden.includes(t));
        const list = visible.filter((t) => !k || t.toLowerCase().indexOf(k) >= 0).slice(0, 60);
        const rows = list.map((t) => `
            <div class="LightgardenSuggest__item${cur.includes(t) ? " LightgardenSuggest__item--on" : ""}" data-v="${escHtml(t)}" title="${escHtml(t)}">
              <span class="LightgardenSuggest__label">${escHtml(t)}</span>
              ${cur.includes(t) ? '<span class="LightgardenSuggest__check">✓</span>' : ""}
              <button type="button" class="LightgardenSuggest__del" data-del="${escHtml(t)}"
                      title="从候选里移除（不会改动文档或仓库文件夹）">${lgIcon("iconClose")}</button>
            </div>`).join("");
        let empty = "";
        if (!list.length) {
          empty = `<div class="LightgardenSuggest__empty">${!pool.length
            ? (kind === "tags" ? "还没有历史标签,直接输入就行"
              : kind === "categories" ? "还没有历史分类,直接输入就行"
              : "这个目录下还没有子文件夹")
            : !visible.length ? "候选都被移除了,可在下方「管理」里恢复"
              : "没有匹配的"}</div>`;
        }
        /* 有隐藏项就给一条回收入口:删错了 / 以后又想用,都能找回来 */
        const foot = hidden.length
          ? `<div class="LightgardenSuggest__foot">
               <span>${kind === "repodir"
                 ? `已隐藏 ${hidden.length} 个目录 · 文件夹不会被删`
                 : `已隐藏 ${hidden.length} 项记忆`}</span>
               <button type="button" class="LightgardenSuggest__manage" data-role="suggest-manage">${showHidden ? "收起" : "管理"}</button>
             </div>
             ${showHidden ? `<div class="LightgardenSuggest__hidden">${hidden.map((v) => `
               <div class="LightgardenSuggest__hiddenRow">
                 <span class="LightgardenSuggest__label">${escHtml(v)}</span>
                 <button type="button" class="LightgardenSuggest__restore" data-restore="${escHtml(v)}">恢复</button>
               </div>`).join("")}</div>` : ""}`
          : "";
        box.innerHTML = rows + empty + foot;
        active = -1;
        put();
      };

      const pick = (btn) => {
        const v = btn.getAttribute("data-v") || "";
        if (!multi) {
          /* 仓库目录这种单值:直接替换,然后触发 input 让「将写入 …」的预览跟着走 */
          input.value = v;
          this._closeSuggest();
          input.dispatchEvent(new Event("input", { bubbles: true }));
          return;
        }
        const cur = chosen();
        if (!cur.includes(v)) {
          cur.push(v);
          input.value = cur.join(", ");
          this._commitMetaAttrQuiet(input);
        }
        /* 点一下 = 选好一个就收起:值已经落到输入框里了,再开一层挡着下面的行反而碍事
           (要连选几个就再点一下那一格,候选还在) */
        this._closeSuggest();
      };

      /* mousedown 拦一下:不然点选项的瞬间输入框先失焦,浮层就没了 */
      box.addEventListener("mousedown", (e) => e.preventDefault());
      box.addEventListener("click", (e) => {
        /* SVG 图标点到的是 <use>,它的 closest 不是每个内核都给全,兜一层父节点 */
        const target = e.target && e.target.closest
          ? e.target : (e.target && e.target.parentElement);
        if (!target) return;
        /* 删除 / 恢复 / 管理排在「选中」之前:这些按钮就长在条目里,
           不先拦住的话,点一下 × 反而会把这个值填进输入框 */
        const del = target.closest("[data-del]");
        if (del) {
          this._hideSuggest(kind, del.getAttribute("data-del"));
          render(filterKw);
          return;
        }
        const restore = target.closest("[data-restore]");
        if (restore) {
          this._unhideSuggest(kind, restore.getAttribute("data-restore"));
          render(filterKw);
          return;
        }
        const manage = target.closest('[data-role="suggest-manage"]');
        if (manage) {
          showHidden = !showHidden;
          render(filterKw);
          /* 恢复列表排在浮层最底下,展开后直接滚过去,别让用户还得自己找 */
          if (showHidden) box.scrollTop = box.scrollHeight;
          return;
        }
        const btn = target.closest(".LightgardenSuggest__item");
        if (btn) pick(btn);
      });

      /* 键盘:↑↓ 挪高亮,回车填入,Esc 收起 —— 手不离键盘也能选。
         回车落在没高亮的地方时,按老规矩「确认这一格」:收起浮层 + 失焦,
         由 change 去写回属性(不然这一下会被上面的守卫吞掉) */
      const onKey = (e) => {
        if (e.key === "Escape") { e.preventDefault(); this._closeSuggest(); return; }
        const list = items();
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          if (!list.length) return;
          e.preventDefault();
          active = e.key === "ArrowDown"
            ? (active + 1) % list.length
            : (active <= 0 ? list.length - 1 : active - 1);
          list.forEach((el, i) => el.classList.toggle("is-active", i === active));
          try { list[active].scrollIntoView({ block: "nearest" }); } catch (err) { /* 忽略 */ }
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          if (list.length && active >= 0) { pick(list[active]); return; }
          this._closeSuggest();
          input.blur();
        }
      };
      const onInput = () => render(lastSeg(input.value));
      input.addEventListener("input", onInput);
      input.addEventListener("keydown", onKey);
      /* 弹窗正文是滚动容器,滚的时候浮层得跟着走,别悬在原地 */
      const onScroll = () => put();
      window.addEventListener("scroll", onScroll, true);
      round.onInput = onInput;
      round.onKey = onKey;
      round.onScroll = onScroll;
      render("");
    }

    _closeSuggest() {
      const s = this._ui.suggest;
      if (!s) return;
      if (s.onInput && s.inputEl) s.inputEl.removeEventListener("input", s.onInput);
      if (s.onKey && s.inputEl) s.inputEl.removeEventListener("keydown", s.onKey);
      if (s.onScroll) window.removeEventListener("scroll", s.onScroll, true);
      if (s.box && s.box.parentNode) s.box.parentNode.removeChild(s.box);
      this._ui.suggest = null;
    }

    /* 属性行的菜单:剪切 / 复制 / 粘贴 / ─── / 移除 —— 对齐思源属性面板那一套。
       anchor 既可能是右键的 MouseEvent,也可能是行尾那个「···」按钮 */
    _openMetaMenu(anchor, input) {
      const key = input.getAttribute("data-meta-attr");
      if (!key) return;
      if (typeof Menu !== "function") {
        showMessage(`${NAME}:当前内核没提供菜单组件,直接用行里的输入框改也行`, "error");
        return;
      }
      const label = key.replace(/^custom-/, "");
      const isFixed = input.getAttribute("data-meta-fixed") === "1";
      const hasValue = String(input.value || "").trim() !== "";
      let menu;
      try {
        menu = new Menu("qy-meta-menu");
      } catch (e) {
        return; /* 内核没给 Menu 就当没菜单,不影响输入 */
      }
      try {
        menu.addItem({
          icon: "iconCut",
          label: "剪切",
          /* 常驻行的值来自设置,「清空」会被下一次重读补回来,干脆不给剪切 */
          disabled: !hasValue || isFixed,
          click: () => this._cutMetaAttr(input),
        });
        menu.addItem({
          icon: "iconCopy",
          label: "复制",
          disabled: !hasValue,
          click: () => this._copyText(String(input.value || "")),
        });
        menu.addItem({
          icon: "iconPaste",
          label: "粘贴",
          click: () => this._pasteIntoMeta(input),
        });
        menu.addSeparator();
        menu.addItem({
          icon: "iconTrashcan",
          /* 常驻行的「移除」只影响这一篇(设置里那条保留),菜单上标出来 */
          label: isFixed ? `这篇不带「${label}」` : `移除「${label}」`,
          click: () => this._removeMetaAttr(input),
        });
        /* 菜单锚点用鼠标事件的坐标:右键和点「···」都带着 clientX/clientY,
           比 getBoundingClientRect 靠得住(卡片刚重绘过时 rect 可能整个是 0)。
           键盘触发(没有坐标)时再退回按钮的 rect */
        let x = Math.round((anchor && anchor.clientX) || 0);
        let y = Math.round((anchor && anchor.clientY) || 0);
        if (!x && !y) {
          const rect = anchor && typeof anchor.getBoundingClientRect === "function"
            ? anchor.getBoundingClientRect()
            : null;
          if (rect && rect.width) {
            x = Math.round(rect.right);
            y = Math.round(rect.bottom + 2);
          }
        }
        menu.open({ x: x, y: y });
        this._raiseMenu(menu);
      } catch (e) {
        showMessage(`${NAME}:菜单打不开 —— ${errText(e)}`, "error");
      }
    }

    /* 把刚弹出的思源菜单抬到插件弹窗之上。
       思源的 `.b3-menu` 默认 z-index 只有 3 —— 在思源界面里够用(那边没有更高的层),
       但压不过发布弹窗的遮罩(9999),不抬一下菜单会被弹窗整个盖住,看着像"菜单没出来" */
    _raiseMenu(menu) {
      const el = (menu && menu.element) || null;
      if (el && el.style) {
        el.style.zIndex = "10050";
        return;
      }
      /* 拿不到实例就用最后挂上的那个菜单兜底 */
      const list = document.querySelectorAll(".b3-menu");
      const last = list[list.length - 1];
      if (last) last.style.zIndex = "10050";
    }

    /* 剪切 = 把值复制走 + 清掉这条属性(思源菜单里就是这个行为) */
    async _cutMetaAttr(input) {
      const docId = this._ui.selectedDocId;
      const key = input.getAttribute("data-meta-attr");
      if (!docId || !key) return;
      const value = String(input.value || "").trim();
      if (value) this._copyText(value);
      input.disabled = true;
      try {
        await this._saveAttrValue(docId, key, "");
        this._noteAttrInCache(docId, key, "");
        await this._ensureDocAttrs(docId, true);
        this._log(`已剪切笔记属性 ${key.replace(/^custom-/, "")} 的值`, "warn");
        this._repaintMetaCard();
      } catch (e) {
        input.disabled = false;
        showMessage(`${NAME}:剪切失败 —— ${errText(e)}`, "error");
      }
    }

    /* 复制到剪贴板:优先用剪贴板 API,拿不到再退回 execCommand */
    _copyText(text) {
      const fallback = () => {
        try {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.setAttribute("readonly", "readonly");
          ta.style.cssText = "position:fixed;left:-9999px;top:0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          document.body.removeChild(ta);
          showMessage(`${NAME}:已复制`);
        } catch (e) {
          showMessage(`${NAME}:复制失败 —— ${errText(e)}`, "error");
        }
      };
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(() => showMessage(`${NAME}:已复制`), fallback);
          return;
        }
      } catch (e) { /* 落到 fallback */ }
      fallback();
    }

    /* 从剪贴板读回来填进这一项,然后照常写回文档属性 */
    _pasteIntoMeta(input) {
      const put = (text) => {
        const v = String(text == null ? "" : text).trim();
        if (!v) {
          showMessage(`${NAME}:剪贴板是空的,手动填一下吧`);
          input.focus();
          return;
        }
        input.value = v;
        this._commitMetaAttr(input);
      };
      try {
        if (navigator.clipboard && navigator.clipboard.readText) {
          navigator.clipboard.readText().then(put, () => {
            showMessage(`${NAME}:读不到剪贴板 —— 内核没给权限,手动填一下吧`, "error");
            input.focus();
          });
          return;
        }
      } catch (e) { /* 落到下面的提示 */ }
      showMessage(`${NAME}:当前环境读不到剪贴板,手动填一下吧`, "error");
      input.focus();
    }

    /* 问一句再动手。为什么不用思源内核的 confirm：
       它是内核自己的浮层,层级比插件弹窗低 —— 在发布弹窗里点「移除」,
       那个确认框会被出版弹窗整个盖住,用户只看到菜单没了、什么也没发生
       (只能先把发布弹窗关掉才「看见」它)。
       这里用自绘弹窗(stack:true),和发布弹窗同一套 DOM,天然压在它上面。 */
    _askConfirm(title, messageHtml, okText) {
      return new Promise((resolve) => {
        let decided = false;
        const done = (v) => {
          if (decided) return;
          decided = true;
          resolve(v);
        };
        this._openModal({
          title: title,
          bodyHtml: `
            <div class="LightgardenVerifyTip">
              ${lgIcon("iconTriangleAlert")}
              <span>${messageHtml}</span>
            </div>`,
          footHtml: `
            <button type="button" class="LightgardenBtn LightgardenBtn--ghost LightgardenBtn--small" data-role="modal-close">取消</button>
            <button type="button" class="LightgardenBtn LightgardenBtn--primary LightgardenBtn--small" data-role="modal-ok">${escHtml(okText || "确定")}</button>`,
          stack: true,
          onConfirm: () => done(true),
          onClose: () => done(false),
        });
      });
    }

    /* 移除一条笔记属性(会同步到思源的属性面板)。
       author 移除后会回落到设置里的作者,date 回落到发布时间 —— 都在预期内。
       常驻属性(设置里那几条)的「移除」只对**这一篇**生效:名单记在
       data.fixedAttrSkips,设置里的配置原样保留,其它文章照旧带;
       卡片底部会出现一条「恢复」,点一下这篇又带上了 */
    async _removeMetaAttr(input) {
      const docId = this._ui.selectedDocId;
      const key = input.getAttribute("data-meta-attr");
      if (!docId || !key) return;
      const label = key.replace(/^custom-/, "");
      const isFixed = input.getAttribute("data-meta-fixed") === "1";
      const ok = await this._askConfirm(
        `${NAME} · 移除属性`,
        isFixed
          ? `这篇文档不再带「${escHtml(label)}」这条<b>常驻属性</b>吗?<br>设置里那条会保留,<b>其它文章照旧带</b>;想改回来,卡片底部有「恢复」。`
          : `从这篇文档里移除「${escHtml(label)}」这条笔记属性吗?(思源的属性面板会同步变化)`,
        "移除"
      );
      if (!ok) return;
      try {
        if (isFixed) {
          this._skipFixedAttr(docId, label, true);
          /* 文档里如果还留着一条同名属性,顺手清掉 */
          await saveDocAttr(docId, key, "").catch(() => null);
          await this._ensureDocAttrs(docId, true);
          this._log(`这篇文档不再带常驻属性:${label}(设置里的配置保留)`, "warn");
        } else {
          await this._saveAttrValue(docId, key, "");
          this._noteAttrInCache(docId, key, "");
          await this._ensureDocAttrs(docId, true);
          this._log(`已移除笔记属性:${label}`, "warn");
        }
        this._repaintMetaCard();
      } catch (e) {
        showMessage(`${NAME}:移除失败 —— ${errText(e)}`, "error");
      }
    }

    /* 值改完 → 写回文档属性。空值等于把这条属性删掉。
       写成功后重读属性并只重画这张卡(整窗重建会把别处的填写也抖掉) */
    async _commitMetaAttr(input) {
      const docId = this._ui.selectedDocId;
      const key = input.getAttribute("data-meta-attr");
      const value = String(input.value || "").trim();
      if (!docId || !key) return;
      if (value === String(input.getAttribute("data-orig") || "")) return; /* 没动就不写 */
      input.disabled = true;
      try {
        await this._saveAttrValue(docId, key, value);
        this._noteAttrInCache(docId, key, value);
        await this._ensureDocAttrs(docId, true);
        this._rememberCats(key, value);
        this._log(`笔记属性已更新:${key.replace(/^custom-/, "")} = ${value || "(已清空)"}`, "ok");
        this._repaintMetaCard();
      } catch (e) {
        input.disabled = false;
        input.value = input.getAttribute("data-orig") || "";
        showMessage(`${NAME}:写回文档属性失败 —— ${errText(e)}`, "error");
      }
    }

    /* 像 _commitMetaAttr,但**不重绘卡片** —— 从候选里连着挑好几个标签时用,
       一重绘卡片浮层就跟着关了 */
    async _commitMetaAttrQuiet(input) {
      const docId = this._ui.selectedDocId;
      const key = input.getAttribute("data-meta-attr");
      const value = String(input.value || "").trim();
      if (!docId || !key) return;
      try {
        await this._saveAttrValue(docId, key, value);
        this._noteAttrInCache(docId, key, value);
        await this._ensureDocAttrs(docId, true);
        input.setAttribute("data-orig", value);
        this._rememberCats(key, value);
        this._log(`笔记属性已更新:${key.replace(/^custom-/, "")} = ${value || "(已清空)"}`, "ok");
      } catch (e) {
        showMessage(`${NAME}:写回文档属性失败 —— ${errText(e)}`, "error");
      }
    }

    /* 把用过的分类记进本地候选表:下次点 categories 直接能选,不用重打 */
    _rememberCats(key, value) {
      /* 标签的池子是整库扫出来缓存在内存里的:自己刚写的值要让它作废,
         下次打开重新扫一遍,不然刚加的标签在自己的候选里都找不到 */
      if (key === "custom-tags") { this._ui.tagPool = null; return; }
      if (key !== "custom-categories" || !value) return;
      const cache = this.data.catCache = this.data.catCache || {};
      value.split(/[,，]/).map((x) => x.trim()).filter(Boolean).forEach((n) => { cache[n] = Date.now(); });
    }

    /* 「添加属性」:在卡片末尾插一行两个输入框(属性名 + 值),回车提交 */
    _openMetaAddRow(btn) {
      const card = btn.closest(".LightgardenMeta");
      if (!card) return;
      const old = card.querySelector('[data-role="meta-new"]');
      if (old) {
        /* 已经开着一行了:别默默什么都不做 —— 名字填了就跳到值那一格 */
        const k = old.querySelector('[data-role="meta-new-key"]');
        const v = old.querySelector('[data-role="meta-new-val"]');
        if (k && String(k.value || "").trim() && v && !String(v.value || "").trim()) v.focus();
        else if (k) k.focus();
        return;
      }
      btn.insertAdjacentHTML("beforebegin", `
        <div class="LightgardenMeta__row LightgardenMeta__row--new" data-role="meta-new">
          <span class="LightgardenMeta__icon">${lgIcon("iconMenu")}</span>
          <input class="LightgardenMeta__input LightgardenMeta__input--key" type="text"
                 data-role="meta-new-key" placeholder="属性名" spellcheck="false" autocomplete="off">
          <input class="LightgardenMeta__input" type="text"
                 data-role="meta-new-val" placeholder="值(回车确认)" spellcheck="false" autocomplete="off">
        </div>`);
      const keyInput = card.querySelector('[data-role="meta-new-key"]');
      const valInput = card.querySelector('[data-role="meta-new-val"]');
      if (keyInput) keyInput.focus();

      let committing = false;
      const commit = async () => {
        if (!keyInput || !valInput || committing) return;
        /* 名字统一落到 custom- 上:用户自己带前缀也认 */
        const raw = String(keyInput.value || "").trim().replace(/^custom-/, "");
        if (!raw) { keyInput.focus(); return; }
        if (!ATTR_KEY_RE.test(raw)) {
          showMessage(`${NAME}:属性名只能用字母、数字、下划线、中划线或中文,且不能以数字开头`, "error");
          keyInput.focus();
          return;
        }
        /* 思源只认「小写字母 + 数字 + 连字符」;swiper_index 这种带下划线的名字
           直接写块属性会被内核拒掉(属性名只能包含小写英文字母、数字和连字符),
           这类名字改存插件里,发布时照样写进 front-matter */
        const local = needLocalAttr(raw);
        const docId = this._ui.selectedDocId;
        if (!docId) return;
        /* title 不是普通属性(它来自文档标题,卡片上那一行也是复用上面那个输入框),
           写进 custom-title 只会在文档里留一条谁都看不见的属性 */
        if (raw.toLowerCase() === "title") {
          showMessage(`${NAME}:title 就是文档标题,改上面那个「文章标题」就行`);
          return;
        }
        /* 空值在思源那边等于「删掉这条属性」:只填名字就回车,那一行会当场消失,
           看着像「刚加的属性又没了」。这里先拦一下,让用户把值补上 */
        const val = String(valInput.value || "").trim();
        if (!val) {
          showMessage(`${NAME}:思源存不了空的属性值 —— 给「${raw}」填个值再按回车`);
          valInput.focus();
          return;
        }
        committing = true;
        try {
          await this._saveAttrValue(docId, raw, val);
          this._noteAttrInCache(docId, raw, val);
          await this._ensureDocAttrs(docId, true);
          this._log(
            local
              ? `已添加属性:${raw} = ${val}(思源不允许这个名字,由插件保管,发布时照样写进 front-matter)`
              : `已给文档添加属性:${raw} = ${val}`,
            "ok"
          );
          this._repaintMetaCard();
        } catch (e) {
          committing = false;
          showMessage(`${NAME}:添加属性失败 —— ${errText(e)}`, "error");
        }
      };
      const onKey = (e) => {
        if (e.key === "Enter") { e.preventDefault(); commit(); }
        if (e.key === "Escape") { e.preventDefault(); this._repaintMetaCard(); }
      };
      if (keyInput) keyInput.addEventListener("keydown", onKey);
      if (valInput) valInput.addEventListener("keydown", onKey);
      /* 名字填完按 Tab/回车跳到值那一格 */
      if (keyInput && valInput) {
        keyInput.addEventListener("blur", () => {
          if (keyInput.value.trim() && !valInput.value) valInput.focus();
        });
        /* 值那一格失焦就落盘:点「发布」或者点别处都算确认,
           免得辛苦填的属性只活在输入框里 */
        valInput.addEventListener("blur", () => {
          if (String(keyInput.value || "").trim()) commit();
        });
      }
    }

    /* 只重画笔记属性那张卡 */
    _repaintMetaCard() {
      this._closeSuggest();
      const scope = this._publishScope();
      const box = scope && scope.querySelector('[data-role="meta-card"]');
      if (!box) return;
      box.outerHTML = this._metaCardHtml();
      this._wireMetaCard(this._ui.publishModal);
    }

    /* 发布前把「笔记属性」里还在编辑中的值先提交掉。
       用户填完封面直接点发布时:点按钮虽然让输入框失焦、change 也会触发,
       但那次保存是异步的,可能还没落地就被下面的重读盖过去 —— 会发出去旧值 */
    async _flushMetaEdits() {
      const scope = this._publishScope();
      if (!scope || this._ui.target !== "hexo") return;
      const pending = [];
      /* 「添加属性」那一行如果还开着、名字也填了,同样要先落地 ——
         这一行只有按回车才会提交,而用户常常是填完名字和值就直接点发布:
         点按钮只让它失焦(值那格还会被自动聚焦),属性只活在 DOM 里,
         发出去的 front-matter 自然没有它。这就是「新加的属性没写进文章」的根儿 */
      const newRow = scope.querySelector('[data-role="meta-new"]');
      if (newRow) {
        const keyEl = newRow.querySelector('[data-role="meta-new-key"]');
        const valEl = newRow.querySelector('[data-role="meta-new-val"]');
        const rawKey = String((keyEl && keyEl.value) || "").trim().replace(/^custom-/, "");
        const rawVal = String((valEl && valEl.value) || "").trim();
        if (rawKey && rawVal) {
          pending.push({ key: `custom-${rawKey}`, value: rawVal });
          this._log(`「添加属性」那一行还没确认,先按填的内容写进文档属性:${rawKey}`, "warn");
        } else if (rawKey) {
          /* 只填了名字:思源存不了空属性,写进去等于删掉,干脆跳过并说一声 */
          this._log(`「添加属性」那一行的「${rawKey}」还没填值,思源存不了空属性,这次跳过它`, "warn");
        }
      }
      scope.querySelectorAll("[data-meta-attr]").forEach((input) => {
        const key = input.getAttribute("data-meta-attr");
        const value = String(input.value || "").trim();
        if (key && value !== String(input.getAttribute("data-orig") || "")) {
          pending.push({ key: key, value: value });
        }
      });
      for (const item of pending) {
        try {
          await this._saveAttrValue(this._ui.selectedDocId, item.key, item.value);
          this._noteAttrInCache(this._ui.selectedDocId, item.key, item.value);
          this._log(`先把刚改的 ${item.key.replace(/^custom-/, "")} 写进了文档属性`,"ok");
        } catch (e) {
          this._log(`属性 ${item.key.replace(/^custom-/, "")} 没写进去 —— ${errText(e)}`,"warn");
        }
      }
    }

    /* 自绘下拉的交互:点开 / 选值 / 点页面别处收起来。
       为什么不用原生 <select> —— 它展开后的那个列表浏览器不给改样式,
       而思源那块下拉(圆角浮层 + 投影 + 选中项蓝字)明显好看得多 */
    _wireSelects(box) {
      const menus = box.querySelectorAll('[data-role="select-menu"]');
      const closeAll = () => menus.forEach((m) => { m.hidden = true; });

      box.querySelectorAll(".LightgardenSelect").forEach((sel) => {
        const btn = sel.querySelector('[data-role="select-btn"]');
        const menu = sel.querySelector('[data-role="select-menu"]');
        if (!btn || !menu) return;

        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const willOpen = menu.hidden;
          closeAll();
          if (!willOpen) return;
          menu.hidden = false;
          /* 下面放不下就翻到上面去 */
          const rect = menu.getBoundingClientRect();
          const flip = rect.bottom > window.innerHeight - 8;
          menu.style.top = flip ? "auto" : "calc(100% + 4px)";
          menu.style.bottom = flip ? "calc(100% + 4px)" : "auto";
        });

        menu.querySelectorAll(".LightgardenSelect__opt").forEach((opt) => {
          opt.addEventListener("click", (e) => {
            e.stopPropagation();
            const value = opt.getAttribute("data-value") || "";
            const key = sel.getAttribute("data-select-key");
            sel.setAttribute("data-value", value);
            const labelEl = sel.querySelector(".LightgardenSelect__text");
            if (labelEl) labelEl.textContent = String(opt.textContent || "").trim();
            menu.querySelectorAll(".LightgardenSelect__opt").forEach((o) => o.classList.remove("is-on"));
            opt.classList.add("is-on");
            closeAll();
            if (!key || this.data[key] === value) return;
            this.data[key] = value;
            this._flushSave();
          });
        });
      });

      /* 点设置面板以外的地方就收掉(整个页面只挂一次) */
      if (!this._selOutsideWired) {
        this._selOutsideWired = true;
        this._selOutside = () => {
          document.querySelectorAll(".LightgardenSelect__menu:not([hidden])").forEach((m) => { m.hidden = true; });
        };
        document.addEventListener("click", this._selOutside);
      }
    }

    /* 这篇文档「上次发布时确认过的」落点:保存位置 + 文件名。
       重新发布必须回到这里,而不是按文档树路径重新推一遍 —— 文档挪了文件夹、
       改了标题,或者当初手动挑了仓库里的某个子目录,都不该把更新写去另一个文件。
       新记录直接存了 dir / fileName;老记录只有 file(相对博客根目录),
       就从那串路径里把「文章目录」前缀和末尾的 .md 去掉反推出来。 */
    _hexoSavedLocation(docId) {
      const rec = docId && this.data.hexoMappings && this.data.hexoMappings[docId];
      if (!rec) return null;
      /* 空字符串也是合法值(文章就放在文章目录根下),所以按「有没有这个字段」判断 */
      if (rec.dir !== undefined && rec.fileName !== undefined) {
        return { dir: String(rec.dir || ""), fileName: String(rec.fileName || "") };
      }
      const rel = String(rec.file || "").trim().replace(/\\/g, "/").replace(/^\/+/, "");
      if (!/\.md$/i.test(rel)) return null;
      const segs = rel.split("/").filter(Boolean);
      const fileName = (segs.pop() || "").replace(/\.md$/i, "");
      if (!fileName) return null;
      const posts = String(this.data.hexoSubdir || "").trim().replace(/\\/g, "/")
        .replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
      let from = 0;
      if (posts.length && posts.every((s, i) => segs[i] === s)) {
        from = posts.length;
      } else {
        /* 后来改过「文章目录」:前缀对不上时按目录名切一刀,
           别把旧的文章目录当成保存位置原样带回来 */
        const tail = posts.length ? posts[posts.length - 1] : "_posts";
        let cut = -1;
        segs.forEach((s, i) => { if (s === tail) cut = i; });
        if (cut < 0) segs.forEach((s, i) => { if (s === "_posts") cut = i; });
        if (cut >= 0) from = cut + 1;
      }
      return { dir: segs.slice(from).join("/"), fileName: fileName };
    }

    /* Hexo 表单当前会写到哪个文件:预览与实际落盘共用这一份计算。
       rel   = 相对博客根目录(存进 hexoMappings,也是「本地关联」里展示的那串)
       inner = 文章目录内的相对路径(判断「这个文件是不是本插件写过的」时用它) */
    _hexoTargetPath() {
      const form = this._ui.form || {};
      const root = String(this.data.hexoRoot || "").trim();
      const postsRel = String(this.data.hexoSubdir || "").trim().replace(/\\/g, "/")
        .replace(/^\/+|\/+$/g, "") || HEXO_DEFAULTS.hexoSubdir;
      const dir = String(form.hexoDir || "").trim().replace(/\\/g, "/")
        .split("/").filter(Boolean).map((seg) => safeFileName(seg)).join("/");
      const name = safeFileName(form.hexoFileName || form.title || "untitled");
      const inner = [dir, `${name}.md`].filter(Boolean).join("/");
      const rel = [postsRel, inner].filter(Boolean).join("/").replace(/\/{2,}/g, "/");
      const env = hexoNodeEnv();
      const abs = root
        ? (env ? joinPath(env.path, root, rel) : `${root.replace(/[\\/]+$/, "")}\\${rel.replace(/\//g, "\\")}`)
        : rel;
      return { rel: rel, inner: inner, postsRel: postsRel, abs: abs, name: name, dir: dir };
    }

    /* 弹窗里那行「将写入 …」:让用户在点发布之前就看清楚会落到哪 */
    _paintHexoPath() {
      const box = this._publishScope();
      const el = box && box.querySelector('[data-role="hexo-path"]');
      if (!el) return;
      const info = this._hexoTargetPath();
      if (!this.data.hexoRoot) {
        el.textContent = "还没填博客根目录 —— 请先到设置 → Hexo 博客里填上";
        return;
      }
      const exists = fileExists(info.abs);
      el.textContent = `${exists ? "将覆盖" : "将写入"}:${info.abs}`;
    }
    /* 发布视图顶部统计卡片:基于两条通道(博客园 + Hexo)的关联记录聚合。
       「草稿」只有博客园那边才有 —— Hexo 写进仓库就算发出去了,没有草稿态 */
    _computePublishStats() {
      const all = this._allRecords();
      const now = new Date();
      const y = now.getFullYear(), mo = now.getMonth(), d = now.getDate();
      const sameDay = (t) => { const x = new Date(t); return x.getFullYear() === y && x.getMonth() === mo && x.getDate() === d; };
      const sameMonth = (t) => { const x = new Date(t); return x.getFullYear() === y && x.getMonth() === mo; };
      const isDraft = (e) => e.plat === "cnblogs" && e.m.isDraft;
      const published = all.filter((e) => !isDraft(e)).length;
      const drafts = all.filter(isDraft).length;
      const today = all.filter((e) => sameDay(e.m.updatedAt)).length;
      const month = all.filter((e) => sameMonth(e.m.updatedAt)).length;
      const daySet = new Set(all.map((e) => { const x = new Date(e.m.updatedAt); return `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`; }));
      let streak = 0;
      const cur = new Date(y, mo, d);
      while (daySet.has(`${cur.getFullYear()}-${cur.getMonth()}-${cur.getDate()}`)) {
        streak++;
        cur.setDate(cur.getDate() - 1);
      }
      return { published, drafts, today, month, streak };
    }

    /* 发布视图统计卡:只管「标签 + 数字 + 一行小提示」。
       不放彩色圆形图标、不加投影 —— 那种装饰会显得很「AI」，
       素净的平卡片更容易融进思源本身的后台观感。
       每张卡都可点:点开弹出对应的明细列表(见 _openStatModal)。 */
    _publishStatsHtml() {
      const s = this._computePublishStats();
      const cards = [
        { key: "published", num: s.published, label: "已发布", hint: `含草稿共 ${s.published + s.drafts} 篇` },
        { key: "month", num: s.month, label: "本月发布", hint: `今日 ${s.today} 篇` },
        { key: "drafts", num: s.drafts, label: "草稿箱", hint: "待完善的草稿" },
        { key: "streak", num: s.streak, label: "连续更新", hint: "保持每日记录(天)" },
      ];
      return `
        <div class="LightgardenStatGrid">
          ${cards.map((c) => `
            <div class="LightgardenStatCard" data-stat="${c.key}" role="button" tabindex="0" title="点击查看明细">
              <div class="LightgardenStatCard__label">${escHtml(c.label)}</div>
              <div class="LightgardenStatCard__num">${c.num}</div>
              <div class="LightgardenStatCard__hint">${escHtml(c.hint)}</div>
            </div>
          `).join("")}
        </div>`;
    }

    /* 统计卡对应的明细:返回 [{ docId, plat, m }](已按发布时间倒序)。
       口径与 _computePublishStats 完全一致,免得卡片上的数字和列表对不上。
       注意「连续更新」不同 —— 它的数字是「天」,走 _streakDays()。 */
    _statEntries(kind) {
      const now = new Date();
      const y = now.getFullYear(), mo = now.getMonth();
      const sameMonth = (t) => { const x = new Date(t); return x.getFullYear() === y && x.getMonth() === mo; };
      const all = this._allRecords();
      const byTime = (a, b) => (b.m.updatedAt || 0) - (a.m.updatedAt || 0);
      const isDraft = (e) => e.plat === "cnblogs" && e.m.isDraft;
      if (kind === "published") return all.filter((e) => !isDraft(e)).sort(byTime);
      if (kind === "drafts") return all.filter(isDraft).sort(byTime);
      if (kind === "month") return all.filter((e) => sameMonth(e.m.updatedAt)).sort(byTime);
      return [];
    }

    /* 连续更新:按天给出(哪几天连着有发布、各发了几篇)。
       返回的条数 = 卡片上那个「天」数,两处不会出现 3 天 / 5 篇这种错位。 */
    _streakDays() {
      const now = new Date();
      const k = (t) => { const x = new Date(t); return `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`; };
      const byDay = {};
      this._allRecords().forEach(({ docId, plat, m }) => {
        const key = k(m.updatedAt);
        (byDay[key] = byDay[key] || []).push({ docId, plat, m });
      });
      const days = [];
      const cur = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      while (byDay[k(cur)]) {
        days.push({
          date: fmtTime(cur.getTime()).slice(0, 10),
          items: byDay[k(cur)].sort((a, b) => (b.m.updatedAt || 0) - (a.m.updatedAt || 0)),
        });
        cur.setDate(cur.getDate() - 1);
      }
      return days;
    }

    /* 点统计卡:把对应的明细列出来 */
    _openStatModal(kind) {
      const meta = {
        published: { title: "已发布", empty: "还没有发布过文档" },
        month: { title: "本月发布", empty: "本月还没有发布过文档" },
        drafts: { title: "草稿箱", empty: "没有草稿" },
        streak: { title: "连续更新", empty: "最近没有连续记录" },
      }[kind];
      if (!meta) return;

      let body = "";
      let count = 0;
      if (kind === "streak") {
        /* 「连续更新」列的是「天」:日期 + 当天发布 + 当天文档 */
        const days = this._streakDays();
        count = days.length;
        body = days.length
          ? `<div class="LightgardenTableScroll">
               <table class="LightgardenTable">
                 <thead><tr><th>日期</th><th>当天发布</th><th>文档</th></tr></thead>
                 <tbody>
                   ${days.map((d) => `
                     <tr>
                       <td class="LightgardenTable__nowrap">${escHtml(d.date)}</td>
                       <td class="LightgardenTable__nowrap">${d.items.length} 篇</td>
                       <td>${d.items.map((it) => {
                         const cur = this._ui.titles[it.docId];
                         const name = cur || it.m.title || "未知文档";
                         return `<div class="LightgardenTable__sub"><span class="LightgardenBadge ${it.plat === "hexo" ? "LightgardenBadge--hexo" : "LightgardenBadge--cnb"}">${it.plat === "hexo" ? "Hexo" : "博客园"}</span>${escHtml(name)}${it.plat === "cnblogs" && it.m.isDraft ? ` <span class="LightgardenBadge LightgardenBadge--draft">草稿</span>` : ""}</div>`;
                       }).join("")}</td>
                     </tr>`).join("")}
                 </tbody>
               </table>
             </div>`
          : lgEmpty("iconInbox", meta.empty);
      } else {
        const list = this._statEntries(kind);
        count = list.length;
        body = list.length
          ? `<div class="LightgardenTableScroll">
               <table class="LightgardenTable">
                 <thead>
                   <tr><th>文档标题</th><th>发布到</th><th>发布时间</th><th class="LightgardenTable__act">操作</th></tr>
                 </thead>
                 <tbody>
                   ${list.map(({ docId, plat, m }) => {
                     const curTitle = this._ui.titles[docId];
                     const name = curTitle || m.title || "未知文档";
                     const gone = curTitle === "";
                     const isHexo = plat === "hexo";
                     return `
                       <tr>
                         <td>
                           <div class="LightgardenTable__title">${escHtml(name)}
                             ${(!isHexo && m.isDraft) ? `<span class="LightgardenBadge LightgardenBadge--draft">草稿</span>` : ""}
                             ${gone ? `<span class="LightgardenBadge LightgardenBadge--warn">文档已删除</span>` : ""}
                           </div>
                         </td>
                         <td><div class="LightgardenTable__sub">
                           <span class="LightgardenBadge ${isHexo ? "LightgardenBadge--hexo" : "LightgardenBadge--cnb"}">${isHexo ? "Hexo" : "博客园"}</span>
                           ${isHexo
                             ? escHtml(m.file || "")
                             : `#${escHtml(m.postId)}${m.url ? ` · ${lgLink(m.url, "打开博文")}` : ""}`}
                         </div></td>
                         <td class="LightgardenTable__nowrap">${escHtml(fmtTime(m.updatedAt))}</td>
                         <td class="LightgardenTable__act">
                           ${gone ? "" : `<button class="LightgardenBtn LightgardenBtn--small LightgardenBtn--ghost" data-locate="${escHtml(docId)}">${lgIcon("iconJumpTo")}定位文档</button>`}
                         </td>
                       </tr>`;
                   }).join("")}
                 </tbody>
               </table>
             </div>`
          : lgEmpty("iconInbox", meta.empty);
      }

      const unit = kind === "streak" ? " 天" : " 篇";
      this._openModal({
        title: `${meta.title}（${count}${unit}）`,
        bodyHtml: body,
        footHtml: `<span class="LightgardenRow__spring"></span>
                   <button type="button" class="LightgardenBtn LightgardenBtn--small" data-role="modal-close">关闭</button>`,
        wide: true,
        onMount: (mask) => {
          mask.querySelectorAll("[data-locate]").forEach((el) =>
            el.addEventListener("click", () => openDoc(this.app, el.dataset.locate)));
        },
      });
    }

    /* 搜索思源文档:结果供「添加文档」弹窗里的可选列表使用 */
    async _searchDocs() {
      this._ui.docLoading = true;
      this._paintPickList();
      try {
        this._ui.docResults = await listDocs(this._ui.docSearch);
      } catch (e) {
        this._ui.docResults = [];
        showMessage(`${NAME}:搜索文档失败 —— ${errText(e)}`, "error");
      }
      this._ui.docLoading = false;
      this._paintPickList();
    }

    /* ============================================================
     * 发布清单:只放「用户自己加进来的文档」,不是思源全部笔记。
     * 数据落在 this.data.publishQueue = [{ id, title, addedAt }]
     * ============================================================ */

    /* 首次使用时,把已经发布过的文档直接铺进清单,列表不至于是空的。
       两条通道的记录都算,同一篇文档只占一行 */
    _queue() {
      if (!Array.isArray(this.data.publishQueue)) {
        const seen = new Set();
        const list = [];
        this._allRecords().forEach((e) => {
          if (seen.has(e.docId)) return;
          seen.add(e.docId);
          list.push({
            id: e.docId,
            title: (e.m && e.m.title) || "",
            addedAt: (e.m && e.m.updatedAt) || Date.now(),
          });
        });
        this.data.publishQueue = list;
      }
      return this.data.publishQueue;
    }

    /* 清单展示用的顺序:按「加入时间」倒序,新加进来的排最前面。
       只排序展示用的副本,不动 data.publishQueue 里的存盘顺序 ——
       补标题、移除、待发布筛选都还按 id 找,顺序不影响它们 */
    _queueSorted() {
      return this._queue().slice().sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    }

    /* 清单里缺标题的(旧数据 / 刚加入的)补一次 —— 只补「当前这一页」要显示的条目:
       分页之后看不见的行不必白发一次查询请求,这也算是按需(懒)加载 */
    async _refreshQueueTitles() {
        const need = this._paginate(this._queueSorted(), this._ui.queuePage).items.filter((it) => !it.title);
      if (!need.length) return;
      try {
        const map = await docTitles(need.map((it) => it.id));
        const changed = [];
        this._queue().forEach((it) => {
          if (!it.title && map[it.id]) {
            it.title = map[it.id];
            changed.push({ type: "queue-set", item: this._journalClone(it) });
          }
        });
        if (changed.length) this._journalAppend(changed);
        this.saveDataSoon();
        this._paintQueue();
      } catch (e) { /* 补标题失败不影响使用 */ }
    }

    /* 加入发布清单。target 可选:给了就直接归到那个平台的发布视图;
       不给就只躺在清单里(状态「未添加」),之后在清单里点芯片再分配 */
    _addToQueue(ids, target) {
      const q = this._queue();
      const have = new Set(q.map((it) => it.id));
      const titleOf = {};
      (this._ui.docResults || []).forEach((r) => { titleOf[r.id] = r.content || ""; });
      const plat = target === "cnblogs" || target === "hexo" ? target : "";
      let n = 0;
      const events = [];
      ids.forEach((id) => {
        if (!id || have.has(id)) return;
        const item = { id, title: titleOf[id] || "", addedAt: Date.now() };
        /* 只在真指定了平台时才落 targets —— 老数据没有它,等于「未指定」 */
        if (plat) this._setQueueTargets(item, [plat]);
        q.push(item);
        events.push({ type: "queue-set", item: this._journalClone(item) });
        n++;
      });
      if (n) {
        this._journalAppend(events);
        this.saveDataSoon();
        this._paintQueue();
        this._refreshQueueTitles();
      }
      return n;
    }

    _removeFromQueue(id, repaint) {
      this.data.publishQueue = this._queue().filter((it) => it.id !== id);
      if (this._ui.selectedDocId === id) this._ui.selectedDocId = "";
      this._journalAppend({ type: "queue-remove", id });
      this._flushSave();
      if (typeof repaint === "function") repaint();
      else this._paintQueue();
      /* 平台工作台的「待发布」也要跟着少一条 */
      if (this._ui.view === "cnblogs" || this._ui.view === "hexo") this._paintPending(this._ui.view);
    }

    /* 清单表格:文档名称 / 发布到(多选芯片) / 加入时间 / 状态。
       没有「操作」列 —— 移除走右键菜单,发布在平台工作台里做 */
    /* ============================================================
     * 分页:发布清单 / 本地关联 两张表共用
     * 两张表都会随发布量一直变长,全部铺出来页面会被拉成几千像素,每次重绘也要
     * 重建上百个 DOM 节点。这里统一按「每页 N 条」切片,只渲染当前这一页:
     * 页面总长恒定,条目再多也只是页数变多;标题查询也只针对当前页。
     * ============================================================ */

    /* 当前每页条数(设置页「列表显示」里可改) */
    _listPageSize() {
      return normListPageSize(this.data.listPageSize);
    }

    /* 按当前每页条数切片。页码越界(删了条目 / 把每页条数调小)时自动收回最后一页 */
    _paginate(list, page) {
      const size = this._listPageSize();
      const total = Math.max(1, Math.ceil(list.length / size));
      const cur = Math.min(Math.max(1, page || 1), total);
      const start = (cur - 1) * size;
      return {
        size: size, total: total, page: cur, count: list.length,
        items: list.slice(start, start + size),
      };
    }

    /* 页码条:左侧总条数,右侧「上一页 / 第 x / y 页 · 每页 n 条 / 下一页」。
       只有一页时返回空串 —— 没得翻的时候不该白占一行 */
    _pagerHtml(role, pg) {
      if (pg.total <= 1) return "";
      return `
        <div class="LightgardenPager">
          <span class="LightgardenField__hint">共 ${pg.count} 篇</span>
          <span class="LightgardenRow__spring"></span>
          <button type="button" class="LightgardenBtn LightgardenBtn--small LightgardenBtn--ghost"
                  data-role="${role}-prev" ${pg.page <= 1 ? "disabled" : ""}>${lgIcon("iconLeft")}上一页</button>
          <span class="LightgardenPager__page">第 ${pg.page} / ${pg.total} 页 · 每页 ${pg.size} 条</span>
          <button type="button" class="LightgardenBtn LightgardenBtn--small LightgardenBtn--ghost"
                  data-role="${role}-next" ${pg.page >= pg.total ? "disabled" : ""}>下一页${lgIcon("iconRight")}</button>
        </div>
      `;
    }

    /* 页码条挂到容器上并接线:翻页只重画这张表,整页不动 */
    _paintPager(host, role, pg, repaint) {
      if (!host) return;
      host.innerHTML = this._pagerHtml(role, pg);
      const prev = host.querySelector(`[data-role="${role}-prev"]`);
      const next = host.querySelector(`[data-role="${role}-next"]`);
      if (prev) prev.addEventListener("click", () => repaint(pg.page - 1));
      if (next) next.addEventListener("click", () => repaint(pg.page + 1));
    }

    /* 清单里的一行。onlyPlat 传了就只显示该平台相关的按钮与副信息 ——
       平台工作台用它,免得在博客园那一页还看到「在文件夹里显示」 */
    _queueRowHtml(it, onlyPlat) {
      const recs = this._recordsOf(it.id);
      const cnb = recs.find((r) => r.plat === "cnblogs");
      const hx = recs.find((r) => r.plat === "hexo");
      /* 状态列两套口径:
         · 平台工作台 —— 这一篇在「这个」平台上是什么状态(草稿 / 已发布 / 未发布)
         · 发布清单 —— 清单只负责把文章分配进发布视图,所以只有「已添加 / 未添加」
           (勾了平台芯片、或者已经发过,都算已添加) */
      const mine = onlyPlat ? recs.find((r) => r.plat === onlyPlat) : null;
      const targets = this._queueTargets(it);
      let statusText, statusCls;
      if (onlyPlat) {
        statusText = "未发布";
        statusCls = "LightgardenStatusBadge--neutral";
        if (mine && mine.m.isDraft) {
          statusText = "草稿";
          statusCls = "LightgardenStatusBadge--warn";
        } else if (mine) {
          statusText = "已发布";
          statusCls = "LightgardenStatusBadge--ok";
        }
      } else {
        const added = targets.length > 0 || recs.length > 0;
        statusText = added ? "已添加" : "未添加";
        statusCls = added ? "LightgardenStatusBadge--ok" : "LightgardenStatusBadge--neutral";
      }
      /* 副信息(博客园 #id / Hexo 路径)不占行高:收进 data-tip,
         鼠标停在行上时用气泡显示(见 _showMetaTip)。
         这样一行只有「名称 + 芯片 + 时间 + 状态 + 按钮」,清单短一半 */
      const tipLines = [];
      if (cnb && onlyPlat !== "hexo") {
        tipLines.push(`<div class="LightgardenMetaTip__line">${lgIcon("iconCloud")}<span>博客园 #${escHtml(cnb.m.postId)}</span></div>`);
      }
      if (hx && onlyPlat !== "cnblogs") {
        tipLines.push(`<div class="LightgardenMetaTip__line">${lgIcon("iconFileText")}<span>Hexo ${escHtml(hx.m.file || "")}</span></div>`);
      }
      const tipAttr = tipLines.length ? ` data-tip="${escHtml(tipLines.join(""))}"` : "";
      const acts = [
        `<button type="button" class="LightgardenActBtn LightgardenActBtn--primary" data-act="publish" data-id="${escHtml(it.id)}"
                 title="${recs.length ? "编辑并重新发布" : "填写信息并发布"}">${lgIcon(recs.length ? "iconEdit" : "iconSend")}</button>`,
      ];
      if (hx && (!onlyPlat || onlyPlat === "hexo")) {
        acts.push(`<button type="button" class="LightgardenActBtn LightgardenActBtn--link" data-act="reveal"
                         data-file="${escHtml(hx.m.file || "")}" title="在资源管理器中显示">${lgIcon("iconFolder")}</button>`);
      }
      if (cnb && cnb.m.url && (!onlyPlat || onlyPlat === "cnblogs")) {
        acts.push(`<button type="button" class="LightgardenActBtn LightgardenActBtn--link" data-act="open"
                         data-url="${escHtml(fixUrl(cnb.m.url))}" title="查看博文">${lgIcon("iconLink")}</button>`);
      }
      acts.push(`<button type="button" class="LightgardenActBtn LightgardenActBtn--danger" data-act="remove" data-id="${escHtml(it.id)}"
                       title="从清单里移除">${lgIcon("iconTrashcan")}</button>`);

      return `
        <tr class="LightgardenDocTable__row${it.id === this._ui.selectedDocId ? " LightgardenDocTable__row--on" : ""}"
            data-id="${escHtml(it.id)}">
          <td>
            <div class="LightgardenDocTable__name"${tipAttr}>
              ${lgIcon("iconFile", "LightgardenDocTable__glyph")}
              <span class="LightgardenDocTable__title">${escHtml(it.title || "未命名文档")}</span>
            </div>
          </td>
          ${onlyPlat ? "" : `<td>${this._targetChipsHtml(it)}</td>`}
          <td class="LightgardenDocTable__time">${escHtml(fmtTime(it.addedAt))}</td>
          <td><span class="LightgardenStatusBadge ${statusCls}"><span class="LightgardenStatusBadge__dot"></span>${escHtml(statusText)}</span></td>
          ${onlyPlat ? `<td class="LightgardenTable__act"><div class="LightgardenActs">${acts.join("")}</div></td>` : ""}
        </tr>`;
    }

    /* 表头单元格:图标 + 列名。照思源「数据库」的列头观感做(每列一个色),
       三个表格(清单 / 待发布 / 已发布)共用,列头风格才一致 */
    _dbHead(icon, text, cls, tone) {
      return `<th${cls ? ` class="${cls}"` : ""}><span class="LightgardenDbHead${
        tone ? ` LightgardenDbHead--tone${tone}` : ""}">${lgIcon(icon)}<span>${escHtml(text)}</span></span></th>`;
    }

    /* 「发布到」支持多选:一行可以同时勾博客园和 Hexo。
       数据落在 item.targets(数组),老版本只存单个 item.target,读的时候升成数组,
       不用写迁移脚本;写的时候顺手同步 target,别处还在读它 */
    _queueTargets(it) {
      if (!it) return [];
      const ok = (t) => t === "cnblogs" || t === "hexo";
      if (Array.isArray(it.targets)) return it.targets.filter(ok);
      return ok(it.target) ? [it.target] : [];
    }

    _setQueueTargets(it, list) {
      const ok = (t) => t === "cnblogs" || t === "hexo";
      const clean = [...new Set((list || []).filter(ok))];
      it.targets = clean;
      if (clean.length) it.target = clean[0];
      else delete it.target;
      return clean;
    }

    /* 清单里「发布到」那一格:两个平台各一枚芯片,点一下就勾上 ——
       想两边都发就两枚都点亮(这就是多选)。
       已经发过的那边芯片是实心的,点它改为打开博文 / 定位文件 */
    _targetChipsHtml(it) {
      const recs = this._recordsOf(it.id);
      const targets = this._queueTargets(it);
      const chips = [
        { plat: "cnblogs", label: "博客园", icon: "iconCloud" },
        { plat: "hexo", label: "Hexo", icon: "iconFileText" },
      ].map(({ plat, label, icon }) => {
        const rec = recs.find((r) => r.plat === plat);
        const on = !!rec || targets.includes(plat);
        const state = rec ? "done" : (on ? "on" : "off");
        const cls = `LightgardenPlatChip LightgardenPlatChip--${plat} LightgardenPlatChip--${state}`;
        if (rec) {
          const url = plat === "cnblogs" ? fixUrl(rec.m.url || "") : "";
          const file = plat === "hexo" ? (rec.m.file || "") : "";
          const can = !!(url || file);
          return `<button type="button" class="${cls}${can ? "" : " LightgardenPlatChip--static"}"
                          data-plat-act="${can ? (plat === "hexo" ? "reveal" : "open") : "none"}"
                          data-id="${escHtml(it.id)}" data-plat="${plat}"
                          data-url="${escHtml(url)}" data-file="${escHtml(file)}"
                          title="${plat === "hexo" ? "已发到 Hexo,点一下在文件夹里显示" : "已发到博客园,点一下打开博文"}">
                    ${lgIcon("iconCheck")}<span>${escHtml(label)}</span>
                  </button>`;
        }
        return `<button type="button" class="${cls}" data-plat-act="toggle"
                        data-id="${escHtml(it.id)}" data-plat="${plat}"
                        title="${on ? `取消发到${label}` : `标记为发到${label}`}">
                  ${lgIcon(icon)}<span>${escHtml(label)}</span>
                </button>`;
      }).join("");
      return `<div class="LightgardenPlatChips">${chips}</div>`;
    }

    /* 表格里那些小按钮与整行的点击。两个视图共用:
       mode === "queue" —— 发布清单没有操作列,点一行只是打开文档,移除走右键菜单;
       其余(平台工作台的待发布) —— 点行直接进发布弹窗 */
    _wireQueueActs(box, repaint, mode) {
      const isQueue = mode === "queue";
      box.querySelectorAll(".LightgardenActBtn").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const act = btn.dataset.act;
          if (act === "open") { window.open(btn.dataset.url); return; }
          if (act === "reveal") { this._revealFile(btn.dataset.file); return; }
          if (act === "remove") { this._removeFromQueue(btn.dataset.id, repaint); return; }
          this._openPublishForDoc(btn.dataset.id);
        });
      });
      /* 「发布到」那两枚平台芯片:点在未发布的那边 = 勾上/取消(可多选),
         点在已发布的那边 = 打开博文 / 定位文件 */
      box.querySelectorAll("[data-plat-act]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const act = btn.dataset.platAct;
          if (act === "open") { if (btn.dataset.url) window.open(btn.dataset.url); return; }
          if (act === "reveal") { if (btn.dataset.file) this._revealFile(btn.dataset.file); return; }
          if (act !== "toggle") return;
          const item = this._queue().find((x) => x.id === btn.dataset.id);
          if (!item) return;
          const cur = this._queueTargets(item);
          const plat = btn.dataset.plat;
          const next = cur.includes(plat) ? cur.filter((t) => t !== plat) : [...cur, plat];
          this._setQueueTargets(item, next);
          this._journalAppend({ type: "queue-set", item: this._journalClone(item) });
          this.saveDataSoon();
          repaint();
          if (this._ui.view === "cnblogs" || this._ui.view === "hexo") this._paintPending(this._ui.view);
        });
      });
      /* 行内副信息(博文 id / 仓库路径)改成悬停气泡:进来停 160ms 才出,
         扫过一行不会闪;移开立刻收 */
      box.querySelectorAll(".LightgardenDocTable__row").forEach((tr) => {
        if (!tr.querySelector("[data-tip]")) return;
        tr.addEventListener("mouseenter", () => this._showMetaTip(tr));
        tr.addEventListener("mouseleave", () => this._hideMetaTip());
      });
      /* 滚动时气泡的位置就不对了,直接收掉。用 window 的捕获阶段监听:
         scroll 事件不冒泡,但捕获能收到任意容器(含表格的横向滚动)的滚动 */
      if (!this._ui.tipScrollBound) {
        this._ui.tipScrollBound = true;
        window.addEventListener("scroll", () => this._hideMetaTip(), { capture: true, passive: true });
      }
      /* 点整行:清单里是「打开这篇文档」,平台工作台里是「进发布弹窗」。
         行内小按钮 / 芯片的判断必须排在前面,否则会被整行点击接管 */
      box.querySelectorAll(".LightgardenDocTable__row").forEach((tr) => {
        tr.addEventListener("click", (e) => {
          if (e.target.closest(".LightgardenActBtn") || e.target.closest("[data-plat-act]")) return;
          if (isQueue) { this._hideMetaTip(); openDoc(this.app, tr.dataset.id); return; }
          this._openPublishForDoc(tr.dataset.id);
        });
        if (isQueue) {
          tr.addEventListener("contextmenu", (e) => {
            if (e.target.closest("[data-plat-act]")) return;
            e.preventDefault();
            this._openQueueRowMenu(tr.dataset.id, e, repaint);
          });
        }
      });
    }

    /* 发布清单的行右键菜单:清单不设「操作」列,「从清单移除」这类动作挪到这里
       (和思源自己的列表习惯一致)。已经发过的条目额外给一个打开入口 */
    _openQueueRowMenu(id, event, repaint) {
      const item = this._queue().find((it) => it.id === id);
      if (!item) return;
      if (typeof Menu !== "function") {
        showMessage(`${NAME}:当前内核没提供菜单组件,移除不了;先禁用再启用一次插件试试`, "error");
        return;
      }
      let menu;
      try { menu = new Menu("qy-queue-row"); } catch (e) { return; }
      const recs = this._recordsOf(id);
      const recOf = (plat) => recs.find((r) => r.plat === plat);
      try {
        menu.addItem({ icon: "iconFile", label: "打开文档", click: () => openDoc(this.app, id) });
        const cnb = recOf("cnblogs");
        if (cnb) {
          menu.addItem({
            icon: "iconCloud",
            label: "打开博客园博文",
            disabled: !cnb.m.url,
            click: () => { if (cnb.m.url) window.open(fixUrl(cnb.m.url)); },
          });
        }
        const hx = recOf("hexo");
        if (hx) {
          menu.addItem({
            icon: "iconFolder",
            label: "在文件夹里显示",
            disabled: !hx.m.file,
            click: () => { if (hx.m.file) this._revealFile(hx.m.file); },
          });
        }
        menu.addSeparator();
        menu.addItem({
          icon: "iconTrashcan",
          label: "从清单移除",
          click: () => this._removeFromQueue(id, repaint),
        });
        menu.open({ x: Math.round((event && event.clientX) || 0), y: Math.round((event && event.clientY) || 0) });
        this._raiseMenu(menu);
      } catch (e) {
        showMessage(`${NAME}:菜单打不开 —— ${errText(e)}`, "error");
      }
    }

    /* —— 悬停气泡 ——
       副信息挂在 body 上而不是行内:表格外层是 overflow 的滚动容器,
       行内绝对定位的气泡会被裁掉。 */
    _hideMetaTip() {
      if (this._ui.metaTipDelay) { clearTimeout(this._ui.metaTipDelay); this._ui.metaTipDelay = null; }
      if (this._ui.metaTipTimer) { clearTimeout(this._ui.metaTipTimer); this._ui.metaTipTimer = null; }
      const el = this._ui.metaTip;
      if (el && el.parentNode) el.parentNode.removeChild(el);
      this._ui.metaTip = null;
    }

    _showMetaTip(tr) {
      const cell = tr && tr.querySelector ? tr.querySelector("[data-tip]") : null;
      const html = cell && cell.dataset ? cell.dataset.tip : "";
      if (!html) return;
      if (this._ui.metaTipDelay) { clearTimeout(this._ui.metaTipDelay); this._ui.metaTipDelay = null; }
      this._ui.metaTipDelay = setTimeout(() => {
        this._ui.metaTipDelay = null;
        this._hideMetaTip();
        const tip = document.createElement("div");
        tip.className = "LightgardenMetaTip";
        tip.innerHTML = html;
        document.body.appendChild(tip);
        /* 先插进 DOM 量尺寸,再决定朝下还是朝上、左右怎么收 */
        const row = tr.getBoundingClientRect();
        const anchor = cell.getBoundingClientRect();
        const h = tip.offsetHeight;
        const w = tip.offsetWidth;
        const below = row.bottom + 6;
        const top = below + h > window.innerHeight - 8 ? Math.max(8, row.top - h - 6) : below;
        const left = Math.min(Math.max(8, anchor.left), Math.max(8, window.innerWidth - w - 8));
        tip.style.top = `${Math.max(8, top)}px`;
        tip.style.left = `${left}px`;
        this._ui.metaTip = tip;
      }, 160);
    }

    _paintQueue() {
      this._hideMetaTip();
      const box = this._ui.root && this._ui.root.querySelector('[data-role="queue-list"]');
      const cnt = this._ui.root && this._ui.root.querySelector('[data-role="queue-count"]');
      const pager = this._ui.root && this._ui.root.querySelector('[data-role="queue-pager"]');
      /* 倒序:最近加入的排最前面 */
      const list = this._queueSorted();
      if (cnt) cnt.textContent = list.length ? `${list.length} 篇` : "";
      if (!box) return;
      if (!list.length) {
        this._ui.queuePage = 1;
        box.innerHTML = `<tr><td colspan="4">${lgEmpty("iconInbox", "清单还是空的 —— 点右上角「添加文档」把要发布的笔记加进来")}</td></tr>`;
        if (pager) pager.innerHTML = "";
        return;
      }
      const pg = this._paginate(list, this._ui.queuePage);
      this._ui.queuePage = pg.page;
      box.innerHTML = pg.items.map((it) => this._queueRowHtml(it)).join("");
      this._paintPager(pager, "queue", pg, (p) => { this._ui.queuePage = p; this._paintQueue(); });
      /* mode=queue:清单没有操作列,点行走「打开文档 + 右键菜单」那套 */
      this._wireQueueActs(box, () => this._paintQueue(), "queue");
    }

    /* 平台工作台的「待发布」:清单里勾了这个平台、而且还没发过的那些。
       一个平台都没勾的只留在清单里(状态是「未添加」),不会自己跑到待发布来 ——
       清单的职责就是「把文档分配到发布视图」,分配靠那两枚芯片 */
    _pendingList(platform) {
      const key = platform === "hexo" ? "hexo" : "cnblogs";
      /* 和清单保持同一套排序:最近加进来的排最前面 */
      return this._queueSorted().filter((it) => {
        if (!this._queueTargets(it).includes(key)) return false;
        return !this._recordsOf(it.id).some((r) => r.plat === key);
      });
    }

    _paintPending(platform) {
      this._hideMetaTip();
      const root = this._ui.root;
      if (!root) return;
      const box = root.querySelector('[data-role="pending-list"]');
      const cnt = root.querySelector('[data-role="pending-count"]');
      const pager = root.querySelector('[data-role="pending-pager"]');
      if (!box) return;
      const list = this._pendingList(platform);
      if (cnt) cnt.textContent = list.length ? `${list.length} 篇` : "";
      if (!list.length) {
        this._ui.pendingPage = 1;
        /* 平台页不能加文档,空态就把路指回清单 —— 别让人对着空表找按钮 */
        box.innerHTML = `<tr><td colspan="4">${lgEmpty("iconInbox", `没有等着发到${platform === "hexo" ? " Hexo " : "博客园"}的文档 · 到「发布清单」添加并勾上这个平台`)}</td></tr>`;
        if (pager) pager.innerHTML = "";
        return;
      }
      const pg = this._paginate(list, this._ui.pendingPage);
      this._ui.pendingPage = pg.page;
      box.innerHTML = pg.items.map((it) => this._queueRowHtml(it, platform)).join("");
      this._paintPager(pager, "pending", pg, (p) => { this._ui.pendingPage = p; this._paintPending(platform); });
      this._wireQueueActs(box, () => this._paintPending(platform), platform);
    }

    /* 添加文档:弹窗里搜思源文档,多选后加进清单。
       顺手可以指定「发到哪个平台」—— 不指定的话两个平台视图都会列出来。
       「发到」会记住上次选的那一项(存在 data.lastPickTarget),下次打开直接落在那儿,
       一批文档都发同一个平台时不用每次再点一下。
       preset 是外部显式指定平台时才传的,优先级高于记忆;目前没有地方传它。 */
    _openAddDocsModal(preset) {
      this._ui.pickerSel = new Set();
      /* 只认这两个平台:存储里的值万一被改坏,也不能落个「三个都没选中」 */
      const remembered = this.data.lastPickTarget === "cnblogs" || this.data.lastPickTarget === "hexo"
        ? this.data.lastPickTarget : "";
      this._ui.pickTarget = preset === "cnblogs" || preset === "hexo" ? preset : remembered;
      this._ui.docSearch = "";
      this._ui.docResults = [];
      const targets = [["", "先不指定"], ["cnblogs", "博客园"], ["hexo", "Hexo"]];
      const body = `
        <div class="LightgardenPickModal">
          <div class="LightgardenSearch">
            ${lgIcon("iconSearch", "LightgardenSearch__icon")}
            <input class="LightgardenInput LightgardenInput--grow" data-role="pick-search"
                   placeholder="搜索思源文档标题,留空显示最近更新的 40 篇">
          </div>
          <div class="LightgardenPickList" data-role="pick-list"></div>
          <div class="LightgardenPickTarget">
            <span class="LightgardenPickTarget__label" title="选平台的话这篇会直接进那个平台的待发布;选「先不指定」就先放清单里,之后点清单里的芯片再分配。下次打开会默认落在上次选的那一项">发到</span>
            <div class="LightgardenSeg" data-role="pick-target">
              ${targets.map(([v, t]) => `
                <label class="LightgardenSeg__item${this._ui.pickTarget === v ? " LightgardenSeg__item--on" : ""}">
                  <input type="radio" name="qy-pick-target" value="${escHtml(v)}" ${this._ui.pickTarget === v ? "checked" : ""}>${escHtml(t)}
                </label>`).join("")}
            </div>
          </div>
        </div>`;
      this._openModal({
        title: "添加文档到发布清单",
        bodyHtml: body,
        footHtml: `<span class="LightgardenPickModal__count" data-role="pick-count"></span>
                   <span class="LightgardenRow__spring"></span>
                   <button type="button" class="LightgardenBtn LightgardenBtn--ghost LightgardenBtn--small" data-role="modal-close">取消</button>
                   <button type="button" class="LightgardenBtn LightgardenBtn--primary LightgardenBtn--small" data-role="modal-ok">添加</button>`,
        wide: true,
        onMount: (mask, close) => {
          const input = mask.querySelector('[data-role="pick-search"]');
          let timer = null;
          input.addEventListener("input", () => {
            this._ui.docSearch = input.value;
            clearTimeout(timer);
            timer = setTimeout(() => this._searchDocs(), 300);
          });
          mask.addEventListener("click", (e) => {
            const t = e.target && e.target.closest ? e.target : (e.target && e.target.parentElement);
            /* 「已在清单」那行的定位按钮:打开文档并收起弹窗,不参与勾选。
               遮罩是盖在思源界面上的,不收掉的话刚打开的文档根本看不见 */
            const loc = t && t.closest("[data-locate]");
            if (loc) {
              openDoc(this.app, loc.getAttribute("data-locate"));
              if (typeof close === "function") close();
              return;
            }
            const row = t && t.closest("[data-pick-id]");
            if (!row || row.dataset.already === "1") return;
            const id = row.dataset.pickId;
            const set = this._ui.pickerSel;
            const on = !set.has(id);
            if (on) set.add(id); else set.delete(id);
            /* 就地切换勾选态,不整表重绘 —— 重绘会丢滚动位置、看着也在闪 */
            row.classList.toggle("LightgardenPickRow--on", on);
            const box = row.querySelector(".LightgardenPickRow__box");
            if (box) box.innerHTML = lgIcon(on ? "iconCheck" : "iconAdd");
            const cnt = mask.querySelector('[data-role="pick-count"]');
            if (cnt) cnt.textContent = set.size ? `已选 ${set.size} 篇` : "";
          });
          /* 点选、键盘改 radio 都走这一处:顺手把「上次选的」记下来,
             下次打开添加弹窗就默认落在这一项 */
          const targetBox = mask.querySelector('[data-role="pick-target"]');
          const syncPickTarget = (e) => {
            const t = e.target && e.target.closest ? e.target : (e.target && e.target.parentElement);
            const label = t && t.closest(".LightgardenSeg__item");
            if (!label || !targetBox.contains(label)) return;
            targetBox.querySelectorAll(".LightgardenSeg__item").forEach((x) =>
              x.classList.remove("LightgardenSeg__item--on"));
            label.classList.add("LightgardenSeg__item--on");
            const inp = label.querySelector("input");
            /* 显式同步一下 radio 本身:点的是 label 文字时,个别内核不会自动勾上 */
            if (inp) inp.checked = true;
            const v = inp ? inp.value : "";
            this._ui.pickTarget = v;
            this.data.lastPickTarget = v === "cnblogs" || v === "hexo" ? v : "";
            this.saveDataSoon();
          };
          if (targetBox) {
            targetBox.addEventListener("click", syncPickTarget);
            targetBox.addEventListener("change", syncPickTarget);
          }
          this._searchDocs();
        },
        onConfirm: () => {
          const picked = this._ui.pickTarget;
          /* 确认添加时再同步一次:外部 preset 指定平台、用户没碰过选择器时也记得住 */
          this.data.lastPickTarget = picked === "cnblogs" || picked === "hexo" ? picked : "";
          this.saveDataSoon();
          const n = this._addToQueue([...(this._ui.pickerSel || [])], picked);
          showMessage(n ? `${NAME}:已把 ${n} 篇加入发布清单` : `${NAME}:没有新增文档`);
        },
        onClose: () => { this._ui.pickerSel = null; },
      });
    }

    /* 添加文档弹窗里的可选列表(顶部那层弹窗) */
    _paintPickList() {
      const masks = document.querySelectorAll(".LightgardenModalMask");
      const mask = masks.length ? masks[masks.length - 1] : null;
      const box = mask && mask.querySelector('[data-role="pick-list"]');
      if (!box) return;
      const cnt = mask.querySelector('[data-role="pick-count"]');
      const sel = this._ui.pickerSel || new Set();
      if (cnt) cnt.textContent = sel.size ? `已选 ${sel.size} 篇` : "";
      if (this._ui.docLoading) {
        box.innerHTML = `<div class="LightgardenEmpty"><span class="LightgardenSpinner"></span><span>搜索中</span></div>`;
        return;
      }
      const rows = this._ui.docResults;
      if (!rows.length) {
        box.innerHTML = lgEmpty("iconSearch", this._ui.docSearch ? "没有匹配的文档" : "还没有任何文档");
        return;
      }
      const inQueue = new Set(this._queue().map((it) => it.id));
      box.innerHTML = rows.map((r) => {
        const already = inQueue.has(r.id);
        const on = already || sel.has(r.id);
        return `
          <div class="LightgardenPickRow${on ? " LightgardenPickRow--on" : ""}${already ? " LightgardenPickRow--done" : ""}"
               data-pick-id="${escHtml(r.id)}" data-already="${already ? "1" : "0"}">
            <span class="LightgardenPickRow__box">${lgIcon(on ? "iconCheck" : "iconAdd")}</span>
            <span class="LightgardenPickRow__title">${escHtml(r.content || "无标题文档")}</span>
            <span class="LightgardenPickRow__meta">${already ? "已在清单" : escHtml(fmtIso(r.updated))}</span>
            ${already ? `<button type="button" class="LightgardenPickRow__locate" data-locate="${escHtml(r.id)}"
                          title="在思源里打开这篇文档（会关掉窗口，已勾选的不保留）">${lgIcon("iconFile")}<span>定位</span></button>` : ""}
          </div>`;
      }).join("");
    }

    /* 选中(或快捷填入)文档后:拉标题 / #标签# / 所在路径 / 笔记属性,预填表单。
       四条各自兜错,谁失败都不连累其它三条 ——
       以前是 Promise.all + 一个大 try:标题那次 SQL 打个喷嚏,笔记属性就一起白读,
       卡片上只剩设置里的常驻属性,看着就像「我发布时加的属性全丢了」。 */
    async _loadDocIntoForm(docId) {
      const form = this._ui.form;
      /* 换了一篇才清缓存。同一篇重开(比如点「重新发布」)时先留着旧的那份:
         万一下面读不到,手上还有东西能显示,总比整张卡空成「只有默认」强 */
      if (this._ui.docAttrsId !== docId) {
        this._ui.docAttrs = null;
        this._ui.docAttrsId = "";
      }
      const [title, tags, hPath, attrs] = await Promise.all([
        docTitle(docId).catch(() => ""),
        docTagList(docId).catch(() => []),
        docHPath(docId).catch(() => ""),
        loadDocAttrsSafe(docId).catch(() => null),
      ]);
      if (title) form.title = title;
      form.docTags = tags || [];
      form.docPath = hPath || "";
      this._applyDocAttrs(docId, attrs);
      if (this.data.autoTags && !form.tagsDirty && (tags || []).length) {
        form.tags = tags.slice();
      }
      /* 换文档 / 重新打开发布弹窗时,Hexo 的落点整体重算一遍:
         发过的回到上次确认的位置,没发过的才按文档树推导。
         传 docId 而不是读 _ui.selectedDocId —— 上面 await 期间选中项可能已经换过 */
      this._applyHexoDefaults(true, docId);
      /* 搜索结果与关键词都保留:重绘后选中的那条仍然留在列表里并高亮,
         用户才看得到「选中了」。清空它们会让列表突然变空,像是操作失败。 */
    }

    /* 把读到的那份属性装进 _ui.docAttrs —— 读失败时的处理全在这里:
       · 读到了(ok):直接用新的;
       · 没读到,但手上还有同一篇的旧值:留着旧的,只打一个「可能不是最新」的标;
       · 没读到、手上也没有:给一份空骨架,同样打标,卡片上会出一条「重读」。 */
    _applyDocAttrs(docId, attrs) {
      const ok = !!(attrs && attrs.ok);
      if (ok) {
        this._ui.docAttrs = this._withLocalExtras(attrs, docId);
        this._ui.docAttrsId = docId;
        this._ui.docAttrsStale = false;
        return this._ui.docAttrs;
      }
      this._ui.docAttrsStale = true;
      if (!this._ui.docAttrs || this._ui.docAttrsId !== docId) {
        this._ui.docAttrs = this._withLocalExtras(attrs || {}, docId);
        this._ui.docAttrsId = docId;
      }
      return this._ui.docAttrs;
    }

    /* 取当前文档的笔记属性(缓存一份;force=true 时强制重读 —— 发布前用,
       免得用户刚在思源里改完属性、弹窗还拿着旧值) */
    async _ensureDocAttrs(docId, force) {
      const id = docId || this._ui.selectedDocId;
      if (!id) return null;
      if (!force && this._ui.docAttrs && this._ui.docAttrsId === id) return this._ui.docAttrs;
      const attrs = await loadDocAttrsSafe(id).catch(() => null);
      return this._applyDocAttrs(id, attrs);
    }

    /* —— 插件侧的自定义属性 ——
       思源 v3.8 起块属性名只许「小写字母 + 数字 + 连字符」,
       swiper_index / MyKey / 中文名 这类名字 setBlockAttrs 会被内核拒掉。
       这类属性就存在插件数据里(data.docExtras[docId] = [{key,value}]):
       思源的属性面板里看不到,发布时照样原样写进 front-matter。 */
    _docExtras(docId) {
      if (!this.data.docExtras || typeof this.data.docExtras !== "object") this.data.docExtras = {};
      const id = String(docId || this._ui.selectedDocId || this._ui.docAttrsId || "");
      if (!id) return [];
      const map = this.data.docExtras;
      if (!Array.isArray(map[id])) map[id] = [];
      return map[id];
    }

    /* 写一条插件侧属性;value 传空 = 删掉这条 */
    _setDocExtra(docId, key, value) {
      const id = String(docId || this._ui.selectedDocId || "");
      if (!id || !key) return "";
      const name = String(key).trim().replace(/^custom-/, "");
      const list = this._docExtras(id);
      const v = String(value == null ? "" : value).trim();
      const at = list.findIndex((x) => String(x.key).toLowerCase() === name.toLowerCase());
      if (!v) {
        if (at >= 0) list.splice(at, 1);
      } else if (at >= 0) {
        list[at].value = v;
      } else {
        list.push({ key: name, value: v });
      }
      this._flushSave();
      return v;
    }

    /* 读完块属性后,把「插件侧保管的那些」挂上去 —— 两条加载路径
       (_loadDocIntoForm / _ensureDocAttrs)都必须过这一道,
       否则重新打开发布弹窗时 swiper_index 这类属性会「消失」 */
    _withLocalExtras(attrs, docId) {
      if (attrs) attrs.localExtras = this._docExtras(docId).slice();
      return attrs;
    }

    /* 一条属性该往哪写:思源能存的写块属性,存不了的写插件侧 */
    _saveAttrValue(docId, key, value) {
      const name = String(key || "").trim().replace(/^custom-/, "");
      if (needLocalAttr(name)) return Promise.resolve(this._setDocExtra(docId, name, value));
      return saveDocAttr(docId, `custom-${name}`, value);
    }

    /* 写完一条属性,顺手把它同步进手上那份缓存。
       为什么不等重读:重读要靠内核,内核偶尔读不回来 —— 那时候卡片会从新值
       退回旧值,用户第一反应就是「我刚填的又没了」。
       缓存先按「我刚写进去的就是对的」更新,重读成不成功都不影响这一眼的显示。 */
    _noteAttrInCache(docId, key, value) {
      const id = String(docId || this._ui.selectedDocId || "");
      const a = this._ui.docAttrs;
      if (!a || !id || this._ui.docAttrsId !== id) return;
      const name = String(key || "").trim().replace(/^custom-/, "");
      if (!name) return;
      const v = String(value == null ? "" : value).trim();
      const low = name.toLowerCase();
      /* 插件侧保管的那些(localExtras):真值在 data.docExtras 里,直接照它刷一遍 */
      if (needLocalAttr(name)) {
        a.localExtras = this._docExtras(id).slice();
        return;
      }
      /* 标准字段:落到对应槽位,空值就是清空 */
      const slot = { date: "date", author: "author", tags: "tags", categories: "categories", cover: "cover" }[low];
      if (slot) {
        a[slot] = v;
        a.from = a.from || {};
        a.from[slot] = v ? "attr" : "";
        return;
      }
      /* 其余自定义属性:在 extras 里增 / 改 / 删。
         title 不在 extras 里(它来自文档标题,由表单值负责),碰它没意义 */
      const list = Array.isArray(a.extras) ? a.extras : (a.extras = []);
      const at = list.findIndex((x) => String(x && x.key).toLowerCase() === low);
      if (!v) {
        if (at >= 0) list.splice(at, 1);
      } else if (at >= 0) {
        list[at].value = v;
      } else {
        list.push({ key: name, value: v });
        list.sort((x, y) => String(x.key).localeCompare(String(y.key)));
      }
    }

    /* Hexo 表单的默认值。
       分类 / 标签 / 封面 / 作者这些都改由「笔记属性」提供,这里只管
       保存位置与文件名 —— 换文档时整体重算,切平台时只补空的。
       已经发过的文档是例外:落点一律回到上次确认的值,**不能**再用文档树
       路径重算,否则「重新发布」会指向另一个目录 / 另一个文件。 */
    _applyHexoDefaults(force, docId) {
      const form = this._ui.form = this._ui.form || {};
      /* 有发布记录就一律以记录为准:整体重算(打开 / 重新打开发布弹窗)时直接覆盖,
         切平台时只补空 —— 用户刚在弹窗里手改过的位置要留着。
         注意「保存位置 = 空」也是确认过的值(文章就放在文章目录根下),
         所以连补空都不能退回文档树推导 */
      const saved = this._hexoSavedLocation(docId || this._ui.selectedDocId);
      const folder = saved
        ? saved.dir
        : (this.data.hexoKeepFolder ? hexoFolderFromHPath(form.docPath) : "");
      const fileName = saved ? saved.fileName : String(form.title || "").trim();
      const fill = (key, value) => {
        if (force || form[key] === undefined || String(form[key]).trim() === "") form[key] = value;
      };
      fill("hexoDir", folder);
      fill("hexoFileName", fileName);
      if (force || form.hexoDeploy === undefined) {
        form.hexoDeploy = this.data.hexoAutoDeploy !== false;
      }
    }

    /* 把当前表单值收进内存(发布弹窗里的输入框 → this._ui.form)。
       表单已搬进弹窗,弹窗没开时这里直接跳过。
       两个平台同屏只渲染一套字段,所以每一项都按「取不到就用原值」读,
       免得在另一个平台的弹窗上把值清成空。 */
    _collectPublishForm() {
      const scope = this._publishScope();
      if (!scope || !scope.querySelector('[data-role="f-title"]')) return;
      const q = (sel) => scope.querySelector(sel);
      const old = this._ui.form || {};
      const val = (sel, fallback) => {
        const el = q(sel);
        return el ? el.value : (fallback === undefined ? "" : fallback);
      };
      const chk = (sel, fallback) => {
        const el = q(sel);
        return el ? el.checked : fallback;
      };
      const tags = (old.tags || []).slice();
      const permEl = q('input[name="Lightgarden-perm"]:checked');
      this._ui.form = {
        title: val('[data-role="f-title"]'),
        desc: val('[data-role="f-desc"]', old.desc || ""),
        featuredImage: val('[data-role="f-feature"]', old.featuredImage || "").trim(),
        tags,
        tagsDirty: old.tagsDirty || false,
        /* 文档里的 #标签# 要带过去 —— _publish 里「合并文档 #标签#」就是靠它;
           之前这里没保留,勾了那个选项也不会真的合并。 */
        docTags: old.docTags || [],
        docPath: old.docPath || "",
        publish: chk('[data-role="f-publish"]', old.publish !== false),
        homeShow: chk('[data-role="f-home"]', old.homeShow !== false),
        allowComments: chk('[data-role="f-comments"]', old.allowComments !== false),
        rss: chk('[data-role="f-rss"]', old.rss !== false),
        pinned: chk('[data-role="f-pin"]', old.pinned === true),
        perm: permEl ? Number(permEl.value) : (old.perm || 0),
        postPwd: val('[data-role="f-pwd"]', old.postPwd || ""),
        entryName: val('[data-role="f-entry"]', old.entryName || "").trim(),
        siteCatId: old.siteCatId,
        collIds: old.collIds || [],
        uploadImages: chk('[data-role="f-upload-img"]', old.uploadImages !== false),
        autoTags: chk('[data-role="f-auto-tags"]', old.autoTags !== false),
        catIds: old.catIds || [],
        /* Hexo 侧:元信息由文档「笔记属性」提供,这里只管落盘位置与部署开关 */
        hexoDir: val('[data-role="f-hexo-dir"]', old.hexoDir || ""),
        hexoFileName: val('[data-role="f-hexo-file"]', old.hexoFileName || ""),
        hexoDeploy: chk('[data-role="f-hexo-deploy"]', old.hexoDeploy !== false),
      };
    }

    _paintCats() {
      const el = this._publishScope() && this._publishScope().querySelector('[data-role="cat-value"]');
      if (!el) return;
      if (!this._hasMetaAuth()) { el.textContent = "未登录"; return; }
      if (this._ui.catsLoading) { el.textContent = "分类加载中…"; return; }
      const sel = (this._ui.form.catIds && this._ui.form.catIds.length
        ? this._ui.form.catIds
        : (this.data.defaultCatIds || [])).slice();
      this._ui.form.catIds = sel;
      if (!this._ui.cats.length) { el.textContent = "博客园暂无分类"; return; }
      el.textContent = sel.length ? `已选 ${sel.length} 项` : "未选择";
    }

    _collectCatIds() {
      return this._ui.form.catIds || [];
    }

    /* 发布页的三份远程数据(个人分类/标签/合集)各自懒加载一次,
       完成后就地重绘自己的芯片容器,不打扰正在输入的用户 */
    _ensureTaxonomy() {
      const auth = this._metaAuth();
      if (!this._hasMetaAuth()) return;

      /* 标签:MetaWeblog 没有「列标签」接口,由最近 50 篇博文的 mt_keywords
         反推。这次是真的会发请求,所以同样加一次性守卫,免得每次重绘都扫一遍 */
      if (!this._ui.tags.length && !this._ui.tagsLoading && !this._ui.tagsFailed) {
        this._ui.tagsLoading = true;
        cnbTags(auth)
          .then((list) => {
            this._ui.tags = list;
            if (!list.length) this._ui.tagsFailed = true;
          })
          .catch((e) => {
            this._ui.tagsFailed = true;
            console.warn(`${NAME}:拉取标签失败 —— ${errText(e)}`);
            if (e.authFailed) this.data.user = null;
          })
          .finally(() => {
            this._ui.tagsLoading = false;
            if (this._publishScope()) { this._paintTagSuggest(); this._paintAccount(); }
          });
      }

      /* 个人分类(随笔分类):MetaWeblog 的 metaWeblog.getCategories。
         早先这里调的是 Movable Type 的 mt.getCategoryList,博客园没实现,
         每次都回 "Failed to handle XmlRpcService call",下拉自然是空的 */
      if (!this._ui.cats.length && !this._ui.catsLoading && !this._ui.catsFailed) {
        this._ui.catsLoading = true;
        cnbCategories(auth)
          .then((list) => { this._ui.cats = list; })
          .catch((e) => {
            /* 方法不存在 / 令牌失效属于确定性失败,标记后不再每次重绘都重试,
               免得控制台被同一条报错刷屏 */
            if (e.unsupported || e.authFailed) this._ui.catsFailed = true;
            console.warn(`${NAME}:拉取分类失败 —— ${errText(e)}`);
            if (e.authFailed) this.data.user = null;
          })
          .finally(() => {
            this._ui.catsLoading = false;
            if (this._publishScope()) { this._paintCats(); this._paintAccount(); }
          });
      }

      if (!this._ui.colls.length && !this._ui.collsLoading && !this._ui.collsFailed) {
        this._ui.collsLoading = true;
        cnbCollections(auth)
          .then((list) => {
            this._ui.colls = list;
            /* 两个候选路由都试过仍解析不出结构,标记失败避免每次重绘都重试 */
            if (!list.length) this._ui.collsFailed = true;
          })
          .catch((e) => {
            console.warn(`${NAME}:拉取合集失败`, e);
            this._ui.collsFailed = true;
            if (e.authFailed) this.data.user = null;
          })
          .finally(() => {
            this._ui.collsLoading = false;
            if (this._publishScope()) { this._paintColls(); this._paintAccount(); }
          });
      }
    }

    /* 合集:多选;列表读不到时给出说明(更新发布仍会保留服务端已有的合集) */
    _paintColls() {
      const el = this._publishScope() && this._publishScope().querySelector('[data-role="coll-value"]');
      if (!el) return;
      if (!this._hasMetaAuth()) { el.textContent = "未登录"; return; }
      if (this._ui.collsLoading) { el.textContent = "合集加载中…"; return; }
      const sel = (this._ui.form.collIds && this._ui.form.collIds.length
        ? this._ui.form.collIds
        : []).slice();
      this._ui.form.collIds = sel;
      if (!this._ui.colls.length) { el.textContent = this._ui.collsFailed ? "合集读取不到" : "暂无合集"; return; }
      el.textContent = sel.length ? `已选 ${sel.length} 项` : "未选择";
    }

    /* —— 通用居中弹窗:遮罩 + 卡片,确定/取消/点遮罩关闭 ——
       stack:true 时不收掉已有的弹窗,而是压在上面(发布弹窗里再开分类/标签选择器);
       关闭时连同「压在自己上面的」一起收掉,不会留下孤儿遮罩。
       dockHtml 是「钉在底部、不跟随滚动」的一块:发布弹窗把日志放这儿 ——
       字段一多 body 就要滚动,日志要是跟着滚,点下发布就看不到实时输出了。 */
    _openModal({ title, bodyHtml, dockHtml, footHtml, onMount, onConfirm, onClose, stack, wide, modalClass }) {
      const host = document.body || this._ui.root;
      if (!host) return null;
      /* 行内悬停气泡是挂在 body 上的,层级比弹窗高:开弹窗前先收掉,别压在弹窗上面 */
      this._hideMetaTip();
      this._ui.modalStack = this._ui.modalStack || [];
      if (!stack) this._clearModals();
      const mask = document.createElement("div");
      mask.className = "LightgardenModalMask";
      mask.__lgOnClose = onClose || null;
      /* footHtml 为空则不渲染底栏(登录弹窗把主按钮放在正文里,底栏留白反而碍眼) */
      mask.innerHTML = `
        <div class="LightgardenModal${wide ? " LightgardenModal--wide" : ""}${modalClass ? ` ${modalClass}` : ""}" role="dialog" aria-modal="true">
          <div class="LightgardenModal__head">
            <span class="LightgardenModal__title">${title}</span>
            <button type="button" class="LightgardenModal__close" data-role="modal-close" aria-label="关闭">${lgIcon("iconClose")}</button>
          </div>
          <div class="LightgardenModal__body">${bodyHtml}</div>
          ${dockHtml ? `<div class="LightgardenModal__dock" hidden>${dockHtml}</div>` : ""}
          ${footHtml ? `<div class="LightgardenModal__foot">${footHtml}</div>` : ""}
        </div>`;
      host.appendChild(mask);
      this._ui.modalStack.push(mask);
      const close = () => {
        const st = this._ui.modalStack || [];
        const idx = st.indexOf(mask);
        const doomed = idx >= 0 ? st.splice(idx) : [mask];
        doomed.forEach((m) => {
          m.remove();
          if (m.__lgOnClose) { try { m.__lgOnClose(); } catch (e) { /* 关闭回调出错不影响其它 */ } }
        });
      };
      mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
      /* 头部 × 与底部「取消」都带 data-role="modal-close",一起绑 */
      mask.querySelectorAll('[data-role="modal-close"]').forEach((btn) => btn.addEventListener("click", close));
      if (onMount) onMount(mask, close);
      if (onConfirm) {
        const ok = mask.querySelector('[data-role="modal-ok"]');
        if (ok) ok.addEventListener("click", () => { onConfirm(mask); close(); });
      }
      return { mask, close };
    }

    /* 收掉所有弹窗(切视图、重绘发布页时用),并跑各自的关闭回调 */
    _clearModals() {
      const st = this._ui.modalStack || [];
      st.splice(0).forEach((m) => {
        m.remove();
        if (m.__lgOnClose) { try { m.__lgOnClose(); } catch (e) { /* 忽略 */ } }
      });
      document.querySelectorAll(".LightgardenModalMask").forEach((el) => el.remove());
    }

    /* 发布表单所在的容器:表单弹窗打开时是弹窗,否则退回标签页根节点 */
    _publishScope() {
      const pm = this._ui.publishModal;
      return (pm && document.body.contains(pm)) ? pm : this._ui.root;
    }

    /* 发布日志容器:弹窗打开时写进弹窗底部那块固定区,关掉后回到页面下方的日志卡片 */
    _logBox() {
      const scope = this._publishScope();
      const el = scope && scope.querySelector('[data-role="log"]');
      return el || null;
    }

    _openCatModal() {
      if (!this._hasMetaAuth()) { this._needPat(); return; }
      /* 统一按字符串比较:分类 id 可能是数字,也可能(博客园没返回 id 时)是标题 */
      const selected = new Set((this._ui.form.catIds || this.data.defaultCatIds || []).map((v) => String(v)));
      let body;
      if (this._ui.catsLoading) {
        body = `<div class="LightgardenEmpty"><span class="LightgardenSpinner"></span><span>分类加载中…</span></div>`;
      } else if (!this._ui.cats.length) {
        body = `<div class="LightgardenEmpty">博客园暂无个人分类<br><span class="LightgardenEmpty__hint">可前往 i.cnblogs.com/posts/categories 创建</span></div>`;
      } else {
        body = `<div class="LightgardenModalList">${this._ui.cats.map((c) => `
          <label class="LightgardenModalList__opt">
            <input type="checkbox" data-cat="${escHtml(c.categoryId)}" ${selected.has(String(c.categoryId)) ||
              selected.has(String(c.rawTitle || c.title)) ? "checked" : ""}>
            <span class="LightgardenModalList__txt">${escHtml(c.title || c.categoryName || c.categoryId)}</span>
          </label>`).join("")}</div>`;
      }
      this._openModal({
        title: "选择个人分类",
        bodyHtml: body,
        footHtml: `<button type="button" class="LightgardenBtn LightgardenBtn--ghost LightgardenBtn--small" data-role="modal-close">取消</button><button type="button" class="LightgardenBtn LightgardenBtn--primary LightgardenBtn--small" data-role="modal-ok">确定</button>`,
        stack: true,
        onConfirm: (mask) => {
          this._ui.form.catIds = [...mask.querySelectorAll('input[data-cat]:checked')].map((el) => taxonomyKey(el.dataset.cat));
          this._paintCats();
        },
      });
    }

    _openCollModal() {
      if (!this._hasMetaAuth()) { this._needPat(); return; }
      const selected = new Set(this._ui.form.collIds || []);
      let body;
      if (this._ui.collsLoading) {
        body = `<div class="LightgardenEmpty"><span class="LightgardenSpinner"></span><span>合集加载中…</span></div>`;
      } else if (!this._ui.colls.length) {
        body = `<div class="LightgardenEmpty">${this._ui.collsFailed ? "合集读取不到" : "暂无合集"}<br><span class="LightgardenEmpty__hint">MetaWeblog 不提供合集接口,需要先挂合集的话到博客园后台设置;更新发布时会保留博文已有的合集</span></div>`;
      } else {
        body = `<div class="LightgardenModalList">${this._ui.colls.map((c) => `
          <label class="LightgardenModalList__opt">
            <input type="checkbox" data-coll="${escHtml(c.id)}" ${selected.has(c.id) ? "checked" : ""}>
            <span class="LightgardenModalList__txt">${escHtml(c.title || c.id)}</span>
          </label>`).join("")}</div>`;
      }
      this._openModal({
        title: "选择合集",
        bodyHtml: body,
        footHtml: `<button type="button" class="LightgardenBtn LightgardenBtn--ghost LightgardenBtn--small" data-role="modal-close">取消</button><button type="button" class="LightgardenBtn LightgardenBtn--primary LightgardenBtn--small" data-role="modal-ok">确定</button>`,
        stack: true,
        onConfirm: (mask) => {
          this._ui.form.collIds = [...mask.querySelectorAll('input[data-coll]:checked')].map((el) => Number(el.dataset.coll));
          this._paintColls();
        },
      });
    }

    _openTagModal() {
      if (!this._hasMetaAuth()) { this._needPat(); return; }
      const body = `
        <div class="LightgardenModal__search">
          <input class="LightgardenInput LightgardenInput--grow" data-role="tag-modal-input" placeholder="搜索已有标签或输入新标签后回车">
          <button type="button" class="LightgardenBtn LightgardenBtn--small" data-role="tag-modal-add">添加</button>
        </div>
        <div class="LightgardenModalTags" data-role="tag-modal-current"></div>
        <div class="LightgardenModal__subtitle">已有标签(点击切换)</div>
        <div class="LightgardenChips LightgardenChips--gap" data-role="tag-modal-existing"></div>`;
      this._openModal({
        title: "选择 / 添加标签",
        bodyHtml: body,
        footHtml: `<button type="button" class="LightgardenBtn LightgardenBtn--ghost LightgardenBtn--small" data-role="modal-close">取消</button><button type="button" class="LightgardenBtn LightgardenBtn--primary LightgardenBtn--small" data-role="modal-ok">确定</button>`,
        stack: true,
        onMount: (mask) => {
          const input = mask.querySelector('[data-role="tag-modal-input"]');
          const rerender = () => this._renderTagModalInner(mask);
          rerender();
          mask.addEventListener("click", (e) => {
            const tg = e.target.closest('[data-tag-toggle]');
            if (tg) { this._tagToggle(tg.dataset.tagToggle); rerender(); return; }
            const rm = e.target.closest('[data-tag-remove]');
            if (rm) { this._tagRemove(rm.dataset.tagRemove); rerender(); return; }
            if (e.target.closest('[data-role="tag-modal-add"]')) {
              if (input.value.trim()) { this._tagAdd(input.value); input.value = ""; rerender(); }
              return;
            }
          });
          input.addEventListener("keydown", (e) => {
            if (e.key === "Enter") { e.preventDefault(); if (input.value.trim()) { this._tagAdd(input.value); input.value = ""; rerender(); } }
          });
        },
        onConfirm: () => { this._renderTagTokens(); },
      });
    }

    _renderTagModalInner(mask) {
      const cur = mask.querySelector('[data-role="tag-modal-current"]');
      const exist = mask.querySelector('[data-role="tag-modal-existing"]');
      if (!cur || !exist) return;
      const tags = this._ui.form.tags || [];
      const set = new Set(tags);
      cur.innerHTML = tags.length
        ? tags.map((t) => `<span class="LightgardenToken">${escHtml(t)}<button type="button" class="LightgardenToken__x" data-tag-remove="${escHtml(t)}">×</button></span>`).join("")
        : `<span class="LightgardenEmpty LightgardenEmpty--inline">还没有选择标签</span>`;
      const existing = this._ui.tags || [];
      exist.innerHTML = existing.length
        ? existing.map((t) => `<span class="LightgardenChips__chip${set.has(t.name) ? " LightgardenChips__chip--on" : ""}" data-tag-toggle="${escHtml(t.name)}">${escHtml(t.name)}</span>`).join("")
        : `<span class="LightgardenEmpty LightgardenEmpty--inline">${this._ui.tagsLoading
          ? "标签读取中…"
          : "已发布博文里还没有标签"}</span>`;
    }

    _tagToggle(name) {
      const set = new Set(this._ui.form.tags || []);
      if (set.has(name)) set.delete(name); else set.add(name);
      this._ui.form.tags = [...set];
      this._ui.form.tagsDirty = true;
    }

    _tagRemove(name) {
      this._ui.form.tags = (this._ui.form.tags || []).filter((t) => t !== name);
      this._ui.form.tagsDirty = true;
    }

    /* 已有标签建议:点一下把标签加进 / 移出输入框 */
    _paintTagSuggest() {
      const main = this._ui.root && this._ui.root.querySelector('[data-role="main"]');
      const box = main && main.querySelector('[data-role="tag-suggest"]');
      if (!box) return;
      if (!this._hasMetaAuth()) return;
      if (this._ui.tagsLoading && !this._ui.tags.length) {
        box.innerHTML = `<span class="LightgardenEmpty LightgardenEmpty--inline"><span class="LightgardenSpinner"></span><span>标签加载中</span></span>`;
        return;
      }
      if (!this._ui.tags.length) {
        box.innerHTML = this._ui.tagsFailed
          ? `<span class="LightgardenEmpty LightgardenEmpty--inline">暂无历史标签,可直接输入</span>`
          : "";
        return;
      }
      const current = new Set(this._ui.form.tags || []);
      box.innerHTML = this._ui.tags.slice(0, 24).map((t) =>
        `<span class="LightgardenChips__chip LightgardenChips__chip--mini${current.has(t.name) ? " LightgardenChips__chip--on" : ""}"
              data-tag="${escHtml(t.name)}">${escHtml(t.name)}</span>`
      ).join("");
      box.querySelectorAll(".LightgardenChips__chip").forEach((el) => {
        el.addEventListener("click", () => this._tagAdd(el.dataset.tag));
      });
    }

    _tagAdd(raw) {
      const arr = (raw || "").split(/[,，]/).map((s) => s.trim()).filter(Boolean);
      if (!arr.length) return;
      const set = new Set(this._ui.form.tags || []);
      arr.forEach((t) => set.add(t));
      this._ui.form.tags = [...set];
      this._ui.form.tagsDirty = true;
      this._renderTagTokens();
    }

    _tagRemoveAt(i) {
      const arr = this._ui.form.tags || [];
      arr.splice(i, 1);
      this._ui.form.tags = arr;
      this._ui.form.tagsDirty = true;
      this._renderTagTokens();
    }

    _renderTagTokens() {
      const scope = this._publishScope();
      const box = scope && scope.querySelector('[data-role="tag-tokens"]');
      if (!box) return;
      const tags = this._ui.form.tags || [];
      box.innerHTML = tags.map((t, i) =>
        `<span class="LightgardenToken">${escHtml(t)}<button type="button" class="LightgardenToken__x" data-i="${i}">×</button></span>`
      ).join("");
      box.querySelectorAll(".LightgardenToken__x").forEach((b) => {
        b.addEventListener("click", () => this._tagRemoveAt(Number(b.dataset.i)));
      });
      const v = scope && scope.querySelector('[data-role="tag-value"]');
      if (v) v.textContent = tags.length ? `已选 ${tags.length} 个` : "未选择";
    }

    _paintMappingStatus() {
      const scope = this._publishScope();
      const box = scope && scope.querySelector('[data-role="mapping-status"]');
      if (!box) return;
      const docId = this._ui.selectedDocId;
      if (this._ui.target === "hexo") {
        const h = this.data.hexoMappings[docId];
        box.innerHTML = h
          ? `<div class="LightgardenMappingTip">
               ${lgIcon("iconFileText", "LightgardenMappingTip__icon")}
               <span>这篇文档上次写进了 <b>${escHtml(h.file || "")}</b>${h.updatedAt ? `,上次发布于 ${escHtml(fmtTime(h.updatedAt))}` : ""}。再次发布会<b>覆盖</b>同一个文件。</span>
             </div>`
          : "";
        return;
      }
      const m = this.data.mappings[docId];
      if (!m) {
        box.innerHTML = "";
        return;
      }
      box.innerHTML = `
        <div class="LightgardenMappingTip">
          ${lgIcon("iconLink", "LightgardenMappingTip__icon")}
          <span>这篇文档已关联博文 #${escHtml(m.postId)}${m.title ? `「${escHtml(m.title)}」` : ""}${m.updatedAt ? `,上次发布于 ${escHtml(fmtTime(m.updatedAt))}` : ""}。再次发布将<b>更新</b>该博文${m.url ? `,${lgLink(m.url, "查看博文")}` : ""}。</span>
        </div>
      `;
    }

    _log(msg, cls) {
      this._ui.logs.push({ msg, cls: cls || "", at: Date.now() });
      /* 有日志了就把底部那块展开 —— 空着的日志区白占 120px,
         小窗口下会把「笔记属性」挤出可视区 */
      const scope = this._publishScope();
      const dock = scope && scope.querySelector(".LightgardenModal__dock");
      if (dock) dock.hidden = false;
      /* 弹窗开着就写进弹窗里的日志框,否则写页面下方的日志卡片 */
      const logEl = this._logBox();
      if (logEl) {
        logEl.insertAdjacentHTML("beforeend", this._logLineHtml(msg, cls));
        logEl.scrollTop = logEl.scrollHeight;
      }
    }

    _logLineHtml(msg, cls) {
      const key = cls || "info";
      const iconMap = { ok: "iconCheck", err: "iconClose", warn: "iconTriangleAlert", info: "iconDot" };
      return `<div class="LightgardenLog__line LightgardenLog__line--${escHtml(key)}">
        ${lgIcon(iconMap[key] || "iconDot", "LightgardenLog__icon")}<span>${escHtml(msg)}</span>
      </div>`;
    }

    _paintLogs() {
      const logEl = this._logBox();
      if (!logEl) return;
      logEl.innerHTML = this._ui.logs.map((l) => this._logLineHtml(l.msg, l.cls)).join("");
      logEl.scrollTop = logEl.scrollHeight;
    }

    /* —— 发布主流程:按当前选中的目标分流 —— */
    async _publish() {
      if (this._ui.publishing) return;
      if (this._ui.target === "hexo") return this._publishToHexo();
      return this._publishToCnblogs();
    }

    /* —— 发布到博客园(MetaWeblog)——
       导出 Markdown → 本地图片传图床 → 合并服务端对象 → 保存 */
    async _publishToCnblogs() {
      this._collectPublishForm();
      const form = this._ui.form;
      const docId = this._ui.selectedDocId;
      const title = String(form.title || "").trim();

      if (!this._hasMetaAuth()) {
        this._needPat();
        return;
      }
      if (!docId) {
        showMessage(`${NAME}:请先选择要发布的文档`, "error");
        return;
      }
      if (!title) {
        showMessage(`${NAME}:博文标题不能为空`, "error");
        return;
      }

      this._ui.publishing = true;
      this._ui.lastUrl = "";
      /* 发布按钮在弹窗里(失败时保留弹窗,方便看日志) */
      const scope = this._publishScope();
      const btn = scope && scope.querySelector('[data-role="do-publish"]');
      let ok = false;
      if (btn) {
        btn.disabled = true;
        btn.innerHTML = `<span class="LightgardenSpinner LightgardenSpinner--btn"></span>发布中…`;
      }

      try {
        /* 1. 导出 Markdown */
        this._log(`导出文档 Markdown(${docId.slice(0, 8)})`);
        const { hPath, content } = await exportDocMarkdown(docId);
        const docName = hPath.split("/").filter(Boolean).pop() || title;
        this._log(`导出完成:「${docName}」共 ${content.length} 字符`, "ok");

        /* 2. 上传本地图片 */
        let md = content;
        const wantImages = form.uploadImages !== false;
        if (wantImages) {
          this._log("检查正文中的本地图片");
          const r = await uploadDocImages(this, md, (msg, cls) => this._log(msg, cls));
          md = r.md;
          if (r.uploaded || r.cached || r.failed) {
            this._log(`图片处理完成:新上传 ${r.uploaded},复用缓存 ${r.cached},失败 ${r.failed}`, r.failed ? "warn" : "ok");
          } else {
            this._log("没有发现需要上传的本地图片", "ok");
          }
        } else {
          this._log("已按设置跳过图片上传", "warn");
        }

        /* 2.5 Markdown → HTML。博客园的 description 是按 HTML 存的:
               直接丢 Markdown 原文,换行会被折叠、标题和表格全变成字面量,
               整篇糊成一大段(之前发出来"很乱"就是这原因) */
        this._log("正文转成 HTML 后发送(博客园按 HTML 渲染)");
        const bodyHtml = await mdToHtml(md);
        this._log(`转换完成:${md.length} 字符 Markdown → ${bodyHtml.length} 字符 HTML`, "ok");

        /* 3. 组装博文:先取服务端完整对象(新建走模板 GET /posts/-1,更新走
           GET /posts/{id}),再把表单字段合并上去 —— 与 vscode-cnb 相同。
           这样合集、发布日期、作者等本插件不管理的字段不会被清掉。 */
        let tags = Array.isArray(form.tags) ? form.tags.slice() : [];
        if (form.autoTags !== false && Array.isArray(form.docTags)) {
          tags = [...new Set([...tags, ...form.docTags])];
        }
        let mapping = this.data.mappings[docId];
        /* 本地没有关联记录(升级前丢了 / 换设备 / 清过缓存):先到服务端找本篇。
           先认正文里的 docId 隐藏标记,再认「标题完全一致」。找不到才真正新建,
           避免同一篇文档每次发出去都变成一篇新博文 */
        if (!(mapping && mapping.postId > 0)) {
          this._log("本地没有关联记录,先到博客园找同一篇(正文标记 → 同名)…");
          const found = await cnbFindPostForDoc(this._metaAuth(), title, docId);
          if (found) {
            mapping = {
              postId: Number(found.id) || found.id,
              title,
              url: found.url || "",
              isDraft: false,
              updatedAt: Date.now(),
            };
            this._log(`找到${found.by === "marker" ? "带本篇标记" : "同名"}的博文 #${found.id},这次会更新它而不是新建`, "warn");
          }
        }
        const isUpdate = !!(mapping && mapping.postId > 0);

        let base = null;
        /* 本地关联里的 postId 只是记录,服务端那篇可能已经被删了。
           这种情况下不能硬走 editPost(会报「您要寻找的随笔不存在」),
           要退回「新建一篇」,发成功后再把关联换成新博文 ID */
        let postMissing = false;
        try {
          if (isUpdate) {
            this._log(`读取原博文 #${mapping.postId}…`);
              base = await cnbGetPostRaw(this._metaAuth(), mapping.postId);
            if (base == null) postMissing = true;
          } else {
            this._log("读取博文默认模板…");
            base = await cnbTemplatePost(this._metaAuth());
          }
        } catch (e) {
          if (isUpdate && /不存在|not\s*exist|no\s*such|invalid\s*post|找不到/i.test(errText(e))) {
            postMissing = true;
            this._log(`服务端没有博文 #${mapping.postId}(多半被删了),先按标题找回同名博文,实在没有才新建`, "warn");
          } else {
            this._log(`读取服务端博文对象失败,改用内置默认值(${errText(e)})`, "warn");
          }
        }

        const post = Object.assign({}, base || {});
        post.id = (isUpdate && !postMissing) ? mapping.postId : -1;
        post.title = title;
        /* 正文是 HTML,别再让博客园按 Markdown 解析 */
        post.postBody = cnbBodyWithMarker(bodyHtml, docId);
        post.isMarkdown = false;
        post.postType = POST_TYPE_BLOG;
        /* 高级选项一组 */
        post.isDraft = form.publish === false;
        post.isPublished = form.publish !== false;
        post.displayOnHomePage = form.homeShow !== false;
        post.isAllowComments = form.allowComments !== false;
        post.includeInMainSyndication = form.rss !== false;
        post.isPinned = form.pinned === true;
        post.accessPermission = Number(form.perm) || 0;
        post.password = form.postPwd ? String(form.postPwd) : null;
        post.entryName = form.entryName ? String(form.entryName) : null;
        post.description = String(form.desc || "");
        post.featuredImage = form.featuredImage ? String(form.featuredImage) : null;
        /* 分类 / 合集 / 标签 */
        post.categoryIds = (form.catIds || []).map(taxonomyKey);
        post.siteCategoryId = form.siteCatId != null ? Number(form.siteCatId) : null;
        post.collectionIds = (form.collIds || []).map(Number);
        post.tags = tags;

        /* 4. 发布 */
        this._log(post.id > 0 ? `更新博文 #${post.id}…` : "创建新博文…");
        const resp = await cnbSavePost(this._metaAuth(), post);
        if (resp.recovered) {
          this._log(`服务端本来就有这篇同名博文,已改为更新 #${resp.id}(本地记的旧 ID 已失效,关联已更正)`, "warn");
        }
        const url = fixUrl(resp.url);
        this._log(`发布成功:博文 #${resp.id} ${url || ""}`, "ok");

        /* 5. 记录关联 */
        const record = {
          postId: resp.id,
          title,
          url,
          isDraft: form.publish === false,
          updatedAt: Date.now(),
        };
        this.data.mappings[docId] = record;
        /* 6. 发布过的留在「发布清单」里(状态列会显示「已发布」),不再自动移出 ——
              想收起来用行尾的垃圾桶手动移出 */
        if (this._ui.selectedDocId === docId) this._ui.selectedDocId = "";
        /* 先写独立事件日志再落 settings:即便随后重载时旧实例用旧内存覆盖了 settings,
           下次 onload 重放日志也能把这条关联找回来 */
        await this._journalAppend({ type: "mapping", docId, record });
        /* 等落盘真的完成:思源会在插件写完 storage 后触发一次插件重载,
           排队写、不等落盘的话,随后那次重载可能读到旧数据 */
        await this._flushSaveAsync();
        this._ui.lastUrl = url;

        /* 这次发出去的标签补进候选项:下次打开标签弹窗不用重新扫一遍博文 */
        if (Array.isArray(post.tags) && post.tags.length) {
          const pool = new Map((this._ui.tags || []).map((t) => [t.name, t]));
          post.tags.forEach((name) => { if (name && !pool.has(name)) pool.set(name, { id: name, name }); });
          this._ui.tags = [...pool.values()].sort((a, b) => a.name.localeCompare(b.name, "zh"));
          this._ui.tagsFailed = false;
        }

        if (this.data.openAfterPublish && url) {
          window.open(url);
        }
        showMessage(`${NAME}:发布成功`);
        ok = true;
      } catch (e) {
        this._log(`发布失败:${errText(e)}`, "err");
        showMessage(`${NAME}:发布失败 —— ${errText(e)}`, "error");
        if (e.authFailed) {
          this.data.user = null;
          this._paintAccount();
        }
      } finally {
        this._ui.publishing = false;
        if (this._ui.root) {
          if (ok) {
            /* 成功:关掉表单弹窗并整体重绘 —— 统计卡、列表状态徽章、关联提示一起刷新 */
            this._clearModals();
            this._refreshPlatformViews();
          } else {
            /* 失败:保留弹窗与日志(失败原因就在日志框里),只把按钮恢复回可点 */
            const mm = this.data.mappings[docId] || null;
            const b2 = scope && scope.querySelector('[data-role="do-publish"]');
            if (b2) {
              b2.disabled = false;
              b2.innerHTML = `${lgIcon("iconSend")}${mm ? "更新到博客园" : "发布到博客园"}`;
            }
            this._paintQueue();
          }
        }
      }
    }

    /* —— 发布到 Hexo ——
       导出 Markdown →(可选)处理本地图片 → 拼 front-matter → 写进博客仓库 →
       (可选)在博客根目录执行部署命令。整条链路都在本机完成,不经过任何外部服务,
       所以没登录博客园也能用。 */
    async _publishToHexo() {
      this._collectPublishForm();
      const form = this._ui.form;
      const docId = this._ui.selectedDocId;
      const title = String(form.title || "").trim();

      /* 前置检查:环境 / 根目录 / 文档 / 标题 —— 都在动手之前一次说清楚 */
      if (!hexoNodeEnv()) {
        showMessage(`${NAME}:${errText(hexoEnvError())}`, "error");
        return;
      }
      const root = String(this.data.hexoRoot || "").trim();
      if (!root) {
        showMessage(`${NAME}:请先在「设置 → Hexo 博客」里填上博客根目录`, "error");
        this._switchView("settings");
        return;
      }
      if (!docId) {
        showMessage(`${NAME}:请先选择要发布的文档`, "error");
        return;
      }
      if (!title) {
        showMessage(`${NAME}:文章标题不能为空`, "error");
        return;
      }

      this._ui.publishing = true;
      const scope = this._publishScope();
      const setBtn = (html, disabled) => {
        const b = scope && scope.querySelector('[data-role="do-publish"]');
        if (!b) return;
        b.disabled = !!disabled;
        b.innerHTML = html;
      };
      setBtn(`<span class="LightgardenSpinner LightgardenSpinner--btn"></span>发布中…`, true);

      const deployCmd = String(this.data.hexoDeployCmd || "").trim();
      const wantDeploy = form.hexoDeploy !== false && !!deployCmd;
      let ok = false;

      try {
        /* 1. 导出 Markdown */
        this._log(`导出文档 Markdown(${docId.slice(0, 8)})`);
        const { hPath, content } = await exportDocMarkdown(docId);
        const docName = hPath.split("/").filter(Boolean).pop() || title;
        this._log(`导出完成:「${docName}」共 ${content.length} 字符`, "ok");

        /* 2. 图片:传图床(PicGo)/ 复制进仓库 / 传博客园图床 / 原样保留 */
        let md = content;

        /* 2.0 块级背景色:赶在图片换链接之前做 —— 它靠「这一块的原文」定位,
           链接一旦换成图床地址,就和 kramdown 里的原文对不上了 */
        const styleMode = this.data.hexoStyleMode;
        if (styleMode === "hex" || styleMode === "class") {
          const r = await wrapStyledBlocks(docId, md, styleMode, (msg, cls) => this._log(msg, cls));
          md = r.md;
          if (r.wrapped) this._log(`块级背景:${r.wrapped} 段已包上背景`, "ok");
          if (r.skipped) this._log(`块级背景:有 ${r.skipped} 段没能在正文里定位,已跳过`, "warn");
        }

        const mode = this.data.hexoImageMode;
        if (mode === "picgo") {
          this._log("把正文里的本地图片交给 PicGo 上传到图床");
          const r = await uploadDocImagesToPicGo(this, md, (msg, cls) => this._log(msg, cls));
          md = r.md;
          this._log(
            r.uploaded || r.cached || r.failed
              ? `图片处理完成:新上传 ${r.uploaded},复用缓存 ${r.cached},失败 ${r.failed}`
              : "没有发现需要处理的本地图片",
            r.failed ? "err" : "ok"
          );
        } else if (mode === "repo") {
          this._log("把正文里的本地图片复制进博客仓库");
          const r = await copyDocImagesToRepo(this, md, (msg, cls) => this._log(msg, cls));
          md = r.md;
          this._log(
            r.copied || r.skipped || r.failed
              ? `图片处理完成:新复制 ${r.copied},仓库里已有 ${r.skipped},失败 ${r.failed}`
              : "没有发现需要处理的本地图片",
            r.failed ? "warn" : "ok"
          );
        } else if (mode === "cnblogs") {
          if (!this._hasMetaAuth()) {
            this._log("图片处理方式是「上传到博客园图床」,但还没登录博客园 —— 本次保持原始链接", "warn");
          } else {
            this._log("把正文里的本地图片上传到博客园图床");
            const r = await uploadDocImages(this, md, (msg, cls) => this._log(msg, cls));
            md = r.md;
            this._log(
              r.uploaded || r.cached || r.failed
                ? `图片处理完成:新上传 ${r.uploaded},复用缓存 ${r.cached},失败 ${r.failed}`
                : "没有发现需要上传的本地图片",
              r.failed ? "warn" : "ok"
            );
          }
        } else {
          this._log("已按设置保留图片原始链接", "warn");
        }

        /* 2.5 文字样式:思源的字体颜色 / 背景色是主题变量,博客上没定义就等于没写 */
        if (styleMode === "hex" || styleMode === "class") {
          const r = convertSiyuanStyles(md, styleMode);
          md = r.md;
          if (r.hexed) {
            this._log(`文字样式:${r.hexed} 处颜色已按当前主题烘焙成具体色值`, "ok");
          } else if (r.classed) {
            this._log(`文字样式:${r.classed} 处颜色已换成类名(sy-c-N / sy-bg-N)`, "ok");
          } else if (!r.unresolved) {
            this._log("没有发现需要转换的文字颜色");
          }
          if (r.unresolved) {
            this._log(`有 ${r.unresolved} 处颜色在思源当前主题里取不到色值,已保留原样 —— 换一套主题再发一次,或者在博客 CSS 里定义对应的 --b3-font-colorN 变量`, "warn");
          }
        }

        /* 3. front-matter:以文档「笔记属性」为准。
           弹窗里刚改、还没提交的先提交,再强制重读一遍 —— 用户很可能刚改完就点发布,
           拿缓存的旧值会把好不容易填好的分类 / 封面丢掉 */
        await this._flushMetaEdits();
        await this._ensureDocAttrs(docId, true);
        if (this._ui.docAttrsStale) {
          this._log("笔记属性这次没从内核读到 —— 用的是上一次读到的值,front-matter 可能不是最新。想稳妥就先点「重读」再发", "warn");
        }
        const meta = this._hexoMeta();
        if (meta.author.from === "设置默认" && meta.author.v) {
          this._log("文档属性里没写 author,这一项用了插件设置里的作者 —— 想逐篇指定就在「笔记属性」里加一个 author", "warn");
        }
        if (meta.date.from === "首次发布") {
          this._log(`date 沿用这篇文章首次发布的时间 ${meta.date.v}(它不是更新时间;要改就在「笔记属性」里直接改 date)`);
        }
        if (meta.fixedWritten.length) {
          this._log(`常驻属性 ${meta.fixedWritten.length} 条会一并写进 front-matter:${meta.fixedWritten.map((x) => `${x.key}: ${x.value}`).join(" / ")}`);
        }
        const blankFixed = meta.fixed.length - meta.fixedWritten.length;
        if (blankFixed > 0) {
          this._log(`另有 ${blankFixed} 条常驻属性这篇还没填值(${meta.fixed.filter((x) => !x.value).map((x) => x.key).join(" / ")}),这次不写进 front-matter`, "warn");
        }
        if (!meta.fixed.length && this.data.hexoFixedAttrsOn === false && fixedAttrRows(this.data).length) {
          this._log("设置里的「常驻属性」已关闭,这次没有写进 front-matter", "warn");
        }
        if (meta.docExtras.length) {
          this._log(`文档自加的 ${meta.docExtras.length} 个属性会一并写进 front-matter:${meta.docExtras.map((x) => x.key).join(" / ")}`);
        }
        const fm = buildHexoFrontMatter({
          title: meta.title.v || title,
          author: meta.author.v,
          tags: splitList(meta.tags.v),
          categories: splitList(meta.categories.v),
          cover: meta.cover.v,
          extras: meta.extras,
          date: meta.date.v,
        });
        const fileBody = `${fm}\n\n${md.trim()}\n`;

        /* 4. 落盘。同名文件有两种情况:本插件上次写过的(直接覆盖,就是更新),
           别人手写的(先问一句,别把人家的文章悄悄冲掉) */
        const info = this._hexoTargetPath();
        const mine = Object.keys(this.data.hexoMappings || {}).some(
          (k) => this.data.hexoMappings[k] && this.data.hexoMappings[k].file === info.rel
        );
        const existed = fileExists(info.abs);
        if (existed && !mine) {
          const go = await this._confirmOverwrite(info.rel);
          if (!go) {
            this._log("已取消:目标文件已存在,没有覆盖", "warn");
            setBtn(`${lgIcon("iconFileText")}发布到 Hexo`, false);
            return;
          }
        }
        writeTextFileSync(info.abs, fileBody);
        this._log(`${existed ? "已覆盖" : "已写入"} ${info.rel}(${fileBody.length} 字符)`, "ok");

        /* 5. 记录关联 —— 「本地关联」里靠它把这篇文档和仓库里的文件对起来。
           date 一并记下:Front-matter 的 date 是「创建时间」,再发布要原样沿用,
           不能每次都改成今天(_firstPublishDate 就是靠这一条) */
        const record = {
          file: info.rel,
          /* 把这次用户确认的落点单独记下来:重新发布时表单照它回填,
             不用再从 file 反推,也不会被文档树推导的位置顶掉 */
          dir: info.dir,
          fileName: info.name,
          title: meta.title.v || title,
          date: meta.date.v,
          cats: splitList(meta.categories.v),
          tags: splitList(meta.tags.v),
          updatedAt: Date.now(),
        };
        this.data.hexoMappings[docId] = record;
        await this._journalAppend({ type: "hexo-mapping", docId, record });
        /* 发布过的**不再从「发布清单」移出** —— 清单就当作这篇文档在这个插件里的状态板:
           发过的留在原地、状态列变成「已发布」,想再发一次直接点那一行;
           真要收起来,行尾的垃圾桶可以手动移出 */
        if (this._ui.selectedDocId === docId) this._ui.selectedDocId = "";
        /* 等这一版数据真的落盘再往下走,别让思源随后那次插件重载读到旧数据 */
        await this._flushSaveAsync();
        this._log(`已记入「本地关联」,共 ${Object.keys(this.data.hexoMappings).length} 条`, "ok");
        this._verifyHexoRecord(docId, record);

        /* 6. 部署 */
        if (wantDeploy) {
          this._log(`在 ${root} 执行:${deployCmd}`);
          this._log("部署期间请不要关闭思源,日志会实时打在上面", "warn");
          const code = await runHexoDeploy(root, deployCmd, (line) => this._log(line));
          if (code !== 0) throw new Error(`部署命令退出码 ${code},请按上面的输出排查`);
          this._log("部署完成,稍等一两分钟即可在博客上看到", "ok");
        } else if (!deployCmd) {
          this._log("没有配置部署命令 —— 文章已就绪,记得回博客目录跑一次 deploy.bat", "warn");
        } else {
          this._log("已按设置跳过自动部署 —— 记得回博客目录跑一次 deploy.bat", "warn");
        }

        ok = true;
        showMessage(`${NAME}:已发布到 Hexo${wantDeploy ? ",部署完成" : ""}`);
      } catch (e) {
        this._log(`发布失败:${errText(e)}`, "err");
        showMessage(`${NAME}:发布失败 —— ${errText(e)}`, "error");
      } finally {
        this._ui.publishing = false;
        if (this._ui.root) {
          if (ok) {
            /* 成功:关掉弹窗整体重绘,统计卡与「本地关联」一起刷新 */
            this._clearModals();
            this._refreshPlatformViews();
          } else {
            /* 失败:保留弹窗与日志,只把按钮恢复回可点 */
            setBtn(`${lgIcon("iconFileText")}${this.data.hexoMappings[docId] ? "更新到 Hexo" : "发布到 Hexo"}`, false);
            this._paintQueue();
          }
        }
      }
    }

    /* 覆盖确认:目标位置已经有同名的、不是本插件写过的文件时先问一句。
       用自绘弹窗而不是思源的 confirm —— 它要压在发布弹窗上面(stack),
       而且这里需要 await 拿到「用户到底点没点继续」 */
    _confirmOverwrite(rel) {
      return new Promise((resolve) => {
        let decided = false;
        const done = (v) => {
          if (decided) return;
          decided = true;
          resolve(v);
        };
        this._openModal({
          title: "目标位置已有同名文件",
          bodyHtml: `
            <div class="LightgardenVerifyTip LightgardenVerifyTip--err">
              ${lgIcon("iconTriangleAlert")}
              <span>博客仓库里已经有一个 <b>${escHtml(rel)}</b>,但它不是本插件写过的文件。
              继续发布会<b>把它覆盖掉</b>,原内容无法找回。</span>
            </div>`,
          footHtml: `<button type="button" class="LightgardenBtn LightgardenBtn--ghost LightgardenBtn--small" data-role="modal-close">取消</button>
                     <button type="button" class="LightgardenBtn LightgardenBtn--primary LightgardenBtn--small" data-role="modal-ok">继续并覆盖</button>`,
          stack: true,
          onConfirm: () => done(true),
          onClose: () => done(false),
        });
      });
    }

    /* 已发布表。platform 传了就只列该平台的记录 —— 平台工作台用它,
       清单视图不传,于是看到的是两条通道合并后的全量 */
    _paintMappedList(platform) {
      const box = this._ui.root && this._ui.root.querySelector('[data-role="mapped-list"]');
      const cnt = this._ui.root && this._ui.root.querySelector('[data-role="mapped-count"]');
      const pager = this._ui.root && this._ui.root.querySelector('[data-role="mapped-pager"]');
      if (!box) return;
      /* 两条通道合并 + 按发布时间倒序:同一天发的文章不会因为平台不同而错位 */
      let entries = this._allRecords().sort((a, b) => (b.m.updatedAt || 0) - (a.m.updatedAt || 0));
      if (platform) entries = entries.filter((e) => e.plat === platform);
      if (cnt) cnt.textContent = entries.length ? `${entries.length} 篇` : "";
      if (!entries.length) {
        this._ui.mappedPage = 1;
        box.innerHTML = lgEmpty("iconInbox", platform
          ? `还没有发到${platform === "hexo" ? " Hexo" : "博客园"}的文档`
          : "还没有通过插件发布过文档,先在「发布清单」里发一篇吧");
        if (pager) pager.innerHTML = "";
        return;
      }
      const pg = this._paginate(entries, this._ui.mappedPage);
      this._ui.mappedPage = pg.page;
      /* 只查「当前这一页」要显示的文档标题:关联记录可能上百条,
         没必要每次重绘都把全部标题问一遍(这就是分页顺带带来的按需加载) */
      const ids = pg.items.map((e) => e.docId);
      const missing = ids.filter((id) => this._ui.titles[id] === undefined);
      const paint = () => {
        box.innerHTML = `
          <table class="LightgardenTable LightgardenDocTable LightgardenDocTable--mapped LightgardenDbTable">
            <colgroup>
              <col class="LightgardenDocTable__c-name">
              <col class="LightgardenDocTable__c-plat">
              <col class="LightgardenDocTable__c-time">
              <col class="LightgardenDocTable__c-mact">
            </colgroup>
            <thead>
              <tr>
                ${this._dbHead("iconFile", "文档标题", "", 3)}
                ${this._dbHead("iconCloud", "发布到", "", 2)}
                ${this._dbHead("iconInbox", "上次发布", "", 4)}
                ${this._dbHead("iconMore", "操作", "LightgardenTable__act", 0)}
              </tr>
            </thead>
            <tbody>
              ${pg.items.map(({ docId, plat, m }) => {
                const curTitle = this._ui.titles[docId];
                const name = curTitle || m.title || "未知文档";
                const gone = curTitle === "";
                const isHexo = plat === "hexo";
                return `
                  <tr>
                    <td>
                      <div class="LightgardenTable__title">${escHtml(name)}
                        ${(!isHexo && m.isDraft) ? `<span class="LightgardenBadge LightgardenBadge--draft">草稿</span>` : ""}
                        ${gone ? `<span class="LightgardenBadge LightgardenBadge--warn">文档已删除</span>` : ""}
                      </div>
                    </td>
                    <td>
                      <button type="button"
                              class="LightgardenPlatChip LightgardenPlatChip--${isHexo ? "hexo" : "cnblogs"} LightgardenPlatChip--done"
                              data-info="${escHtml(docId)}" data-plat="${plat}"
                              title="点一下看${isHexo ? "仓库里的文件路径" : "博文地址"}">
                        ${lgIcon("iconCheck")}<span>${isHexo ? "Hexo" : "博客园"}</span>
                      </button>
                    </td>
                    <td class="LightgardenTable__nowrap">${escHtml(fmtTime(m.updatedAt))}</td>
                    <td class="LightgardenTable__act"><div class="LightgardenActs LightgardenActs--nowrap">
                      ${gone ? "" : `<button type="button" class="LightgardenActBtn LightgardenActBtn--text LightgardenActBtn--primary" data-repub="${escHtml(docId)}" data-plat="${plat}" title="重新发布">${lgIcon("iconRefresh")}<span>重新发布</span></button>`}
                      ${gone ? "" : `<button type="button" class="LightgardenActBtn LightgardenActBtn--text LightgardenActBtn--link" data-locate="${escHtml(docId)}" title="定位文档">${lgIcon("iconJumpTo")}<span>定位文档</span></button>`}
                      ${gone ? "" : `<button type="button" class="LightgardenActBtn LightgardenActBtn--text LightgardenActBtn--link" data-info="${escHtml(docId)}" data-plat="${plat}" title="${isHexo ? "查看文件位置" : "查看博文地址"}">${lgIcon("iconLink")}<span>查看地址</span></button>`}
                      <button type="button" class="LightgardenActBtn LightgardenActBtn--text LightgardenActBtn--danger" data-unbind="${escHtml(docId)}" data-plat="${plat}" title="解除关联">${lgIcon("iconLinkOff")}<span>解除关联</span></button>
                    </div></td>
                  </tr>
                `;
              }).join("")}
            </tbody>
          </table>
        `;
        /* 「发布到」芯片:路径 / 地址收进弹窗,表格里只留平台名 */
        box.querySelectorAll("[data-info]").forEach((el) =>
          el.addEventListener("click", () => this._openMappedInfoModal(el.dataset.info, el.dataset.plat)));
        box.querySelectorAll("[data-repub]").forEach((el) =>
          el.addEventListener("click", () => this._goPublishDoc(el.dataset.repub, el.dataset.plat)));
        box.querySelectorAll("[data-locate]").forEach((el) =>
          el.addEventListener("click", () => openDoc(this.app, el.dataset.locate)));
        box.querySelectorAll("[data-unbind]").forEach((el) =>
          el.addEventListener("click", () => {
            const docId = el.dataset.unbind;
            const isHexo = el.dataset.plat === "hexo";
            const tip = isHexo
              ? "解除后插件不再跟踪这篇文档与仓库里那个 .md 文件的关系(文件本身不会被删)。继续吗?"
              : "解除后插件不再跟踪这篇文档与博文的对应关系(博客园上的博文不受影响)。继续吗?";
            confirm(`${NAME} · 解除关联`, tip, () => {
              if (isHexo) delete this.data.hexoMappings[docId];
              else delete this.data.mappings[docId];
              this._journalAppend({
                type: isHexo ? "hexo-mapping" : "mapping",
                docId,
                record: null,
              });
              this._flushSave();
              this._paintMappedList(platform);
              showMessage(`${NAME}:已解除关联`);
            });
          }));

        this._paintPager(pager, "mapped", pg, (p) => { this._ui.mappedPage = p; this._paintMappedList(platform); });
      };
      if (missing.length) {
        docTitles(missing).then((t) => {
          Object.assign(this._ui.titles, t);
          if (this._ui.root && this._ui.root.contains(box)) paint();
        });
      } else {
        paint();
      }
    }

    /* 「发布到」那枚芯片点开看详情:这张表一行就是一次发布记录,
       具体落在哪个文件 / 哪个地址太长,放在表格里会把整行撑乱,收到弹窗里更清爽 */
    _openMappedInfoModal(docId, plat) {
      const key = plat === "hexo" ? "hexo" : "cnblogs";
      const rec = this._recordOf(docId, key);
      if (!rec) return;
      const isHexo = key === "hexo";
      const name = this._ui.titles[docId] || rec.title || "未知文档";
      /* 注意:_recordOf 返回的就是映射对象本身({ file | url, postId, updatedAt, title }),
         不再套一层 .m(那是 _recordsOf 的返回形状) */
      const target = isHexo ? String(rec.file || "") : fixUrl(rec.url || "");
      const row = (k, v, mono) => `<div class="LightgardenInfoList__row">
          <span class="LightgardenInfoList__k">${escHtml(k)}</span>
          <span class="LightgardenInfoList__v${mono ? " LightgardenInfoList__v--mono" : ""}">${v}</span>
        </div>`;
      const body = `<div class="LightgardenInfoList">
        ${row("文档", escHtml(name))}
        ${row(isHexo ? "仓库文件" : "博文地址", target ? escHtml(target) : "—", true)}
        ${isHexo ? "" : row("博文编号", `#${escHtml(rec.postId)}`)}
        ${row("上次发布", escHtml(fmtTime(rec.updatedAt)))}
      </div>`;
      this._openModal({
        title: isHexo ? "Hexo 文件位置" : "博客园博文地址",
        bodyHtml: body,
        footHtml: `<button type="button" class="LightgardenBtn LightgardenBtn--ghost LightgardenBtn--small" data-role="modal-close">关闭</button>
                   <button type="button" class="LightgardenBtn LightgardenBtn--ghost LightgardenBtn--small" data-role="info-copy"${target ? "" : " disabled"}>${lgIcon("iconCopy")}复制</button>
                   <button type="button" class="LightgardenBtn LightgardenBtn--primary LightgardenBtn--small" data-role="info-open"${target ? "" : " disabled"}>${isHexo ? `${lgIcon("iconFolder")}在文件夹里显示` : `${lgIcon("iconLink")}打开博文`}</button>`,
        onMount: (mask) => {
          const copyBtn = mask.querySelector('[data-role="info-copy"]');
          if (copyBtn) {
            copyBtn.addEventListener("click", async () => {
              const ok = await copyText(target);
              showMessage(ok ? `${NAME}:已复制${isHexo ? "文件路径" : "博文地址"}` : `${NAME}:复制失败`, ok ? "" : "error");
            });
          }
          const openBtn = mask.querySelector('[data-role="info-open"]');
          if (openBtn) {
            openBtn.addEventListener("click", () => {
              if (!target) return;
              if (isHexo) this._revealFile(target);
              else window.open(target);
            });
          }
        },
      });
    }

    /* 「重新发布」:直接打开发布弹窗(选中文档 / 预填表单都在 _openPublishForDoc 里)。
       从哪一行点进来说明本来就要发到那个平台,弹窗就直接落在该平台上 */
    async _goPublishDoc(docId, plat) {
      if (!docId) return;
      if (plat === "hexo" || plat === "cnblogs") {
        this._ui.target = plat;
        this.data.lastTarget = plat;
        this.saveDataSoon();
      }
      await this._openPublishForDoc(docId);
    }

    /* ============================================================
     * 视图二:设置
     * ============================================================ */

    /* 设置页:左侧分类 + 右侧内容(结构与轻语的设置面板一致)。
       菜单和搜索框只画一次,切分类/过滤只重画右侧那块,输入框不重建、不丢焦点。 */
    _renderSettingsView(main) {
      main.innerHTML = `
        <aside class="LightgardenSetSide" data-role="set-side">
          <div class="LightgardenSetSide__head">
            ${lgIcon("iconSettings", "LightgardenSetSide__headIcon")}<span>设置</span>
          </div>
          <input type="text" class="LightgardenSetSide__search" data-role="set-search" placeholder="搜索">
          <nav class="LightgardenSetSide__cats" data-role="set-cats"></nav>
        </aside>
        <div class="LightgardenSetMain" data-role="set-main"></div>
      `;
      this._paintSetCats();
      this._paintSetMain();
      this._wireSetSearch();
    }

    /* 当前分类:只认 SETTING_PANES 里的 key(旧值 / 手滑传进来的都回到第一个) */
    _settingPane() {
      const key = this._ui.settingPane;
      return SETTING_PANES.some((it) => it.key === key) ? key : SETTING_PANES[0].key;
    }

    _settingPaneDef(key) {
      return SETTING_PANES.find((it) => it.key === (key || this._settingPane())) || SETTING_PANES[0];
    }

    /* 搜索关键词:标题 + 说明都参与匹配(与轻语同一口径)。
       用来过滤分类 / 分组 / 设置项,不需要重画 DOM,只翻 hidden */
    _settingFilter() {
      return String(this._ui.settingFilter || "").trim().toLowerCase();
    }

    /* 某个分类下有没有命中项:用来决定分类按钮显不显示 */
    _paneHasMatch(pane) {
      const f = this._settingFilter();
      if (!f) return true;
      if (String(pane.label || "").toLowerCase().indexOf(f) >= 0) return true;
      return pane.groups.some((g) => g.items.some((it) => this._itemSearchText(it).indexOf(f) >= 0));
    }

    _itemSearchText(it) {
      return `${it.title || ""} ${it.desc || ""}`.toLowerCase();
    }

    /* 分类按钮:搜索时只留命中的分类 */
    _paintSetCats() {
      const box = this._ui.root && this._ui.root.querySelector('[data-role="set-cats"]');
      if (!box) return;
      const cur = this._settingPane();
      box.innerHTML = SETTING_PANES.filter((p) => this._paneHasMatch(p)).map((p) => `
        <button type="button" class="LightgardenSetSide__cat${p.key === cur ? " LightgardenSetSide__cat--on" : ""}"
                data-cat="${p.key}">${lgIcon(p.icon, "LightgardenSetSide__catIcon")}<span>${escHtml(p.label)}</span></button>
      `).join("");
      box.querySelectorAll("[data-cat]").forEach((el) => {
        el.addEventListener("click", () => {
          if (this._settingPane() === el.dataset.cat) return;
          /* 搜索期间手动点分类:清空搜索时不再把分类拉回原处(与轻语同一条规则) */
          if (this._settingFilter()) this._ui.settingPicked = true;
          this._ui.settingPane = el.dataset.cat;
          this._paintSetCats();
          this._paintSetMain();
        });
      });
    }

    /* 右侧主区:一个分类 → 若干「分组标题 + 卡片 + 设置项」 */
    /* 头像那两个按钮:选图 / 恢复默认。file input 临时造一个,不常驻 DOM */
    _wireAvatarCtrl(box) {
      const pick = box.querySelector(`[data-role="avatar-pick"]`);
      if (pick) {
        pick.addEventListener("click", () => {
          const inp = document.createElement("input");
          inp.type = "file";
          inp.accept = "image/png,image/jpeg,image/webp,image/gif";
          inp.addEventListener("change", () => {
            if (inp.files && inp.files[0]) this._pickAvatar(inp.files[0]);
          });
          inp.click();
        });
      }
      const clear = box.querySelector(`[data-role="avatar-clear"]`);
      if (clear) clear.addEventListener("click", () => this._clearAvatar());
    }

    _paintSetMain() {
      const box = this._ui.root && this._ui.root.querySelector('[data-role="set-main"]');
      if (!box) return;
      const pane = this._settingPaneDef();
      box.innerHTML = pane.groups.map((g) => `
        <div class="LightgardenSetGroup" data-group="${escHtml(g.title || "")}">
          ${g.title ? `<div class="LightgardenSetGroup__label">${escHtml(g.title)}</div>` : ""}
          <div class="LightgardenSetGroup__card">
            <div class="LightgardenSetGroup__body">${g.items.map((it) => this._setItemHtml(it)).join("")}</div>
          </div>
        </div>
      `).join("");
      this._wireSetItems(box, pane);
      this._wireAvatarCtrl(box);
      this._applySettingFilter();
    }

    /* 单个设置项:左边标题 + 说明,右边控件。
       data-search 供搜索过滤用(存的是静态文案,带数字的标题另走在 note 里);
       data-set-item 是「可被搜索隐藏的行」的统一标记(账号卡片不是 .LightgardenSetItem) */
    _setItemHtml(it) {
      const extra = this._setItemExtra(it);
      if (it.type === "account") {
        return `
          <div class="LightgardenAvatarCard" data-set-item data-key="${escHtml(it.key)}"
               data-search="${escHtml(this._itemSearchText(it))}">${this._accountCtrlHtml()}</div>
        `;
      }
      return `
        <div class="LightgardenSetItem${it.block ? " LightgardenSetItem--block" : ""}" data-set-item data-key="${escHtml(it.key)}"
             data-search="${escHtml(this._itemSearchText(it))}">
          <div class="LightgardenSetItem__text">
            <div class="LightgardenSetItem__title">${escHtml(it.title)}${extra.titleHtml}</div>
            ${it.desc ? `<div class="LightgardenSetItem__desc">${extra.descHtml}</div>` : ""}
          </div>
          <div class="LightgardenSetItem__ctrl">${this._setCtrlHtml(it)}</div>
        </div>
      `;
    }

    /* 「设置项」动态部分:值 / 计数 / 说明里的红色提醒,统一在这里拼 */
    _setItemExtra(it) {
      const raw = this._setItemValue(it);
      return {
        value: raw.value, count: raw.count,
        titleHtml: raw.suffix ? `<span class="LightgardenSetItem__note">${escHtml(raw.suffix)}</span>` : "",
        descHtml: `${escHtml(it.desc || "")}${it.warn ? `<span class="LightgardenSetItem__warn">${escHtml(it.warn)}</span>` : ""}`,
      };
    }

    /* 取设置项的当前值:开关 / 数字读各自的规则,清空项读对应数据表的条数,
       其余(文本、分段)直接读同名的数据键 */
    _setItemValue(it) {
      if (it.type === "toggle") return { value: !!this.data[it.key], count: 0, suffix: "" };
      if (it.type === "num") return { value: this._listPageSize(), count: 0, suffix: "" };
      if (it.type === "clear") {
        const src = this._clearSource(it.key);
        const n = Object.keys(src).length;
        /* 图床缓存额外标一下体积 —— 一张图一条「路径 → 地址」,
           看到数字才知道攒到多大了、什么时候值得清 */
        const size = it.size && n ? ` · ${fmtBytes(utf8Bytes(JSON.stringify(src)))}` : "";
        return { value: n, count: n, suffix: `(${n} ${it.unit || ""}${size})` };
      }
      /* 只读状态项(令牌那行)不把值拿出来 —— 那是令牌,任何情况下都不该进 DOM */
      if (it.type === "status") return { value: "", count: 0, suffix: "" };
      /* 常驻属性列表:标题旁标一下配了几条(值留空的也算,它只是这篇还没填) */
      if (it.type === "attrs") {
        const n = fixedAttrRows(this.data).length;
        return { value: "", count: n, suffix: n ? `(${n} 条)` : "(空)" };
      }
      return { value: String(this.data[it.key] == null ? "" : this.data[it.key]), count: 0, suffix: "" };
    }

    /* 「清空」类设置项对应的数据表 */
    _clearSource(key) {
      if (key === "assetCache") return this.data.assetCache || {};
      if (key === "picgoCache") return this.data.picgoCache || {};
      if (key === "hexoMappings") return this.data.hexoMappings || {};
      return this.data.mappings || {};
    }

    _setCtrlHtml(it) {
      const v = this._setItemValue(it);
      if (it.type === "avatar") {
        /* 头像:预览 + 选图 + 恢复默认。图片存在 data/public 下,不占 assets */
        const url = this._avatarUrl();
        return `
          <div class="LightgardenAvatarPick">
            <div class="LightgardenAvatarPick__pic">
              <img src="${escHtml(url || DEFAULT_AVATAR)}" alt="">
            </div>
            <button type="button" class="LightgardenBtn LightgardenBtn--small" data-role="avatar-pick">
              ${lgIcon("iconAdd")}选择图片
            </button>
            ${url ? `<button type="button" class="LightgardenBtn LightgardenBtn--small LightgardenBtn--ghost" data-role="avatar-clear">恢复默认</button>` : ""}
          </div>`;
      }
      if (it.type === "toggle") {
        return `<label class="LightgardenSwitch">
            <input type="checkbox" data-role="t-${it.key}" ${v.value ? "checked" : ""}>
            <span class="LightgardenSwitch__slider"></span>
          </label>`;
      }
      if (it.type === "num") {
        return `<input type="number" class="LightgardenSetInput" data-role="s-pagesize"
                       value="${v.value}" min="${LIST_PAGE_SIZE_MIN}" max="${LIST_PAGE_SIZE_MAX}" step="1"
                       inputmode="numeric" aria-label="每页条数">`;
      }
      if (it.type === "select") {
        /* 选项文字长的时候用下拉,别挤成一行胶囊。
           原生 <select> 展开后的列表浏览器不给改样式,所以照思源的样子自己画一个
           (交互接线在 _wirePaneHexo 里) */
        const opts = it.options || [];
        const hit = opts.find((o) => o.value === v.value) || opts[0] || { value: "", label: "" };
        return `
          <div class="LightgardenSelect" data-select-key="${escHtml(it.key)}" data-value="${escHtml(hit.value)}">
            <button type="button" class="LightgardenSelect__btn" data-role="select-btn">
              <span class="LightgardenSelect__text">${escHtml(hit.label)}</span>
              <i class="LightgardenSelect__arrow"></i>
            </button>
            <div class="LightgardenSelect__menu" data-role="select-menu" hidden>
              ${opts.map((o) => `<button type="button" class="LightgardenSelect__opt${o.value === hit.value ? " is-on" : ""}" data-value="${escHtml(o.value)}">${escHtml(o.label)}</button>`).join("")}
            </div>
          </div>`;
      }
      if (it.type === "seg") {
        /* 复用发布弹窗里那套分段胶囊(.LightgardenSeg / __item),两边观感一致 */
        return `<div class="LightgardenSeg" role="radiogroup">
            ${(it.options || []).map((o) => `
              <label class="LightgardenSeg__item${v.value === o.value ? " LightgardenSeg__item--on" : ""}">
                <input type="radio" name="Lightgarden-set-${escHtml(it.key)}" value="${escHtml(o.value)}"
                       data-seg-key="${escHtml(it.key)}" ${v.value === o.value ? "checked" : ""}>${escHtml(o.label)}
              </label>`).join("")}
          </div>`;
      }
      if (it.type === "clear") {
        return `<button type="button" class="LightgardenSetBtn LightgardenSetBtn--danger"
                        data-role="${escHtml(CLEAR_ROLE[it.key] || "s-clear")}">${lgIcon("iconClear")}清空</button>`;
      }
      if (it.type === "status") {
        const st = this._statePillHtml();
        return `<div class="LightgardenSetStatusWrap">${st.link}${st.pill}</div>`;
      }
      if (it.type === "attrs") {
        /* 常驻属性列表:一行 = 属性名 + 值,末尾一列删除;下面「添加属性」加一行空行。
           显示用的是**原始数据**(没填完的行也要看得到),写进文章的是 fixedAttrList 清洗后的那份 */
        const rows = Array.isArray(this.data.hexoFixedAttrs) ? this.data.hexoFixedAttrs : [];
        const off = this.data.hexoFixedAttrsOn === false;
        return `
          <div class="LightgardenAttrList${off ? " LightgardenAttrList--off" : ""}" data-role="attr-list">
            ${rows.length ? rows.map((row, i) => `
              <div class="LightgardenAttrRow" data-attr-row="${i}">
                <input class="LightgardenAttrRow__key" type="text" data-role="attr-key" data-idx="${i}"
                       value="${escHtml(String((row && row.key) || ""))}" placeholder="属性名"
                       spellcheck="false" autocomplete="off">
                <input class="LightgardenAttrRow__val" type="text" data-role="attr-val" data-idx="${i}"
                       value="${escHtml(String((row && row.value) || ""))}" placeholder="值(可留空)"
                       spellcheck="false" autocomplete="off">
                <button type="button" class="LightgardenAttrRow__del" data-role="attr-del" data-idx="${i}"
                        title="删除这一条">${lgIcon("iconClose")}</button>
              </div>`).join("") : `<div class="LightgardenAttrList__empty">还没有常驻属性</div>`}
            <button type="button" class="LightgardenAttrList__add" data-role="attr-add">
              ${lgIcon("iconAdd")}<span>添加属性</span>
            </button>
          </div>`;
      }
      if (it.type === "lumina") {
        const files = (this.data.blogYaml && Array.isArray(this.data.blogYaml.files)) ? this.data.blogYaml.files : [];
        const has = files.indexOf(YML_ONLY_FILE) >= 0;
        const scan = this._ymlScan();
        const found = !!(scan.ok && scan.files.some((f) => f.name === YML_ONLY_FILE));
        let tip;
        if (has) tip = `已接管 ${YML_ONLY_FILE}`;
        else if (!scan.ok) tip = scan.reason;
        else if (!found) tip = `source/_data 里没有 ${YML_ONLY_FILE}`;
        else tip = "还没导入";
        return `<div class="LightgardenSetText">
            <span class="LightgardenYml__impState${has ? " LightgardenYml__impState--on" : ""}">${escHtml(tip)}</span>
            ${has
              ? `<button type="button" class="LightgardenSetBtn" data-role="s-lumina-import">${lgIcon("iconRefresh")}重新导入</button>
                 <button type="button" class="LightgardenSetBtn LightgardenSetBtn--danger" data-role="s-lumina-remove">${lgIcon("iconClear")}移除</button>`
              : `<button type="button" class="LightgardenSetBtn" data-role="s-lumina-import"${found ? "" : " disabled"}>${lgIcon("iconAdd")}导入</button>`}
          </div>`;
      }
      if (it.type === "text") {
        return `<div class="LightgardenSetText">
            <input type="text" class="LightgardenSetInput${it.wide ? " LightgardenSetInput--wide" : ""}"
                   data-text-key="${escHtml(it.key)}" value="${escHtml(v.value)}"
                   placeholder="${escHtml(it.placeholder || "")}" spellcheck="false" autocomplete="off">
            ${it.verify ? `<button type="button" class="LightgardenSetBtn" data-role="s-hexo-check">${lgIcon("iconShieldCheck")}检测</button>` : ""}
          </div>`;
      }
      return "";
    }

    /* 账号卡片:头像 + 昵称/博客地址 + 右侧动作(与轻语的资料卡片同一套) */
    _accountCtrlHtml() {
      const user = this.data.user;
      const on = !!(user && user.displayName);
      const hasPat = !!this.data.pat;
      const name = on ? (user.displayName || "") : (hasPat ? "待验证" : "未登录");
      const sub = on
        ? `博客地址:${user.blogApp || "未知"}`
        : (hasPat ? "已保存令牌,但还没连接成功 —— 点「登录」重新验证一次"
          : "登录博客园,才能把思源文档发布到你的博客");
      return `
        <div class="LightgardenAvatarCard">
          <div class="LightgardenAvatarCard__row">
            ${on && user.avatar
              ? `<img class="LightgardenAvatarCard__img" src="${escHtml(fixUrl(user.avatar))}" alt="头像">`
              : `<span class="LightgardenAvatarCard__img LightgardenAvatarCard__img--glyph">${lgIcon("iconAccount")}</span>`}
            <div class="LightgardenAvatarCard__info">
              <div class="LightgardenAvatarCard__name">${escHtml(name)}</div>
              <div class="LightgardenAvatarCard__subtitle">${escHtml(sub)}</div>
            </div>
            <div class="LightgardenAvatarCard__actions">
              <button type="button" class="LightgardenSetBtn" data-role="s-login">${on ? "重新登录" : "登录"}</button>
              ${on ? `<button type="button" class="LightgardenSetBtn" data-role="s-logout">退出登录</button>` : ""}
            </div>
          </div>
        </div>
      `;
    }

    /* 状态胶囊:未登录中性灰 / 待验证警告色 / 已登录主色 */
    _statePillHtml() {
      const user = this.data.user;
      const on = !!(user && user.displayName);
      const hasPat = !!this.data.pat;
      const cls = on ? " --on" : (hasPat ? " --warn" : "");
      const text = on ? "已登录" : (hasPat ? "待验证" : "未登录");
      const link = on && user.blogApp
        ? `<a class="LightgardenLink" target="_blank" href="${escHtml(fixUrl(`https://www.cnblogs.com/${user.blogApp}/`))}">打开博客${lgIcon("iconLink")}</a>`
        : "";
      return { pill: `<span class="LightgardenSetStatus${cls}">${escHtml(text)}</span>`, link: link };
    }

    /* —— 接线:分类内的控件。整块重画后重新绑,选择器都限定在这个面板里 —— */
    _wireSetItems(box, pane) {
      if (pane.key === "account") this._wirePaneAccount(box);
      else if (pane.key === "defaults") this._wirePaneDefaults(box);
      else if (pane.key === "display") this._wirePaneDisplay(box);
      else if (pane.key === "hexo") this._wirePaneHexo(box);
      else if (pane.key === "lumina") this._wirePaneLumina(box);
      else this._wirePaneData(box);
    }

    /* 说说设置：只有「导入 / 重新导入 / 移除」三件事。
       这一版只接管 lumina.yml，所以不给下拉，直接对着这一个文件来 */
    _wirePaneLumina(box) {
      const imp = box.querySelector('[data-role="s-lumina-import"]');
      if (imp) {
        imp.addEventListener("click", () => {
          const scan = this._ymlScan();
          if (!scan.ok) { showMessage(`${NAME}:${scan.reason}`, "error"); return; }
          if (!scan.files.some((f) => f.name === YML_ONLY_FILE)) {
            showMessage(`${NAME}:source/_data 里没有 ${YML_ONLY_FILE}`, "error");
            return;
          }
          this._ymlImport(YML_ONLY_FILE);
          this._paintSetMain();
        });
      }
      const rm = box.querySelector('[data-role="s-lumina-remove"]');
      if (rm) {
        rm.addEventListener("click", () => {
          this._ymlUnimport(YML_ONLY_FILE);
          this._paintSetMain();
        });
      }
    }

    _wirePaneAccount(box) {
      const loginBtn = box.querySelector('[data-role="s-login"]');
      if (loginBtn) loginBtn.addEventListener("click", () => this._openLoginModal());
      const logoutBtn = box.querySelector('[data-role="s-logout"]');
      if (!logoutBtn) return;
      logoutBtn.addEventListener("click", () => {
        confirm(`${NAME} · 退出登录`, "将清除本机保存的博客园令牌与账号信息(博客园上的博文不受影响)。继续吗?", () => {
          this.data.pat = "";
          this.data.metaUsername = "";
          this.data.user = null;
          this._flushSave();
          this._paintAccount();
          showMessage(`${NAME}:已退出登录`);
          this._paintSetMain();
        });
      });
    }

    _wirePaneDefaults(box) {
      /* 开关即时落盘:拨一下存一次(与轻语的设置面板一致,没有保存按钮) */
      const FORM_KEY = { defaultDraft: "publish", uploadImages: "uploadImages", autoTags: "autoTags" };
      ["defaultDraft", "uploadImages", "autoTags", "openAfterPublish"].forEach((key) => {
        const input = box.querySelector(`[data-role="t-${key}"]`);
        if (!input) return;
        input.addEventListener("change", () => {
          this.data[key] = input.checked;
          /* 内存里的发布表单默认值一起改,否则要等重启插件才生效 */
          const fk = FORM_KEY[key];
          if (fk && this._ui.form) {
            this._ui.form[fk] = key === "defaultDraft" ? !input.checked : input.checked;
          }
          /* 顺手把当前分类选择一起落盘,否则只在内存里改过的默认分类一重启就丢 */
          this.data.defaultCatIds = this._collectCatIds();
          this._flushSave();
        });
      });
    }

    _wirePaneDisplay(box) {
      /* 每页条数:清空 / 乱输时退回上一次的值(Number("") 是 0,不单独判空会被收口成下限),
         越界按边界收口 */
      const input = box.querySelector('[data-role="s-pagesize"]');
      if (!input) return;
      const commitSize = (raw) => {
        const prev = this._listPageSize();
        const txt = String(raw == null ? "" : raw).trim();
        const n = Number(txt);
        const size = (txt === "" || !Number.isFinite(n))
          ? prev
          : Math.min(Math.max(Math.floor(n), LIST_PAGE_SIZE_MIN), LIST_PAGE_SIZE_MAX);
        this.data.listPageSize = size;
        this._flushSave();
        /* 每页条数一变,原来的页码就没意义了;回到发布页会从第 1 页重新分页 */
        this._ui.queuePage = 1;
        this._ui.mappedPage = 1;
        input.value = String(size);
      };
      input.addEventListener("change", () => commitSize(input.value));
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); commitSize(input.value); }
      });
    }

    _wirePaneData(box) {
      /* 两个清空按钮都做成「先确认、并说明后果」——图片缓存原来点一下就清,最容易误触 */
      const cacheBtn = box.querySelector('[data-role="s-clear-cache"]');
      if (cacheBtn) {
        cacheBtn.addEventListener("click", () => {
          confirm(`${NAME} · 清空图片上传缓存`,
            "下一次发布时,文档里的本地图片会被重新上传一遍,博客园图床里因此多出重复图片。" +
            "已经发布出去的博文里的图片链接不受影响。确定清空吗?",
            () => {
              this.data.assetCache = {};
              this._flushSave();
              showMessage(`${NAME}:已清空图片缓存,下次发布会重新上传图片`);
              this._paintSetMain();
            });
        });
      }
      const picgoBtn = box.querySelector('[data-role="s-clear-picgo"]');
      if (picgoBtn) {
        picgoBtn.addEventListener("click", () => {
          confirm(`${NAME} · 清空 PicGo 图床缓存`,
            "下一次发布到 Hexo 时,文档里的本地图片会重新交给 PicGo 传一遍,新图床里因此多出重复图片。" +
            "已经发布出去的文章里的图片链接不受影响。确定清空吗?",
            () => {
              this.data.picgoCache = {};
              this._flushSave();
              showMessage(`${NAME}:已清空 PicGo 图床缓存,下次发布会重新上传图片`);
              this._paintSetMain();
            });
        });
      }
      const mapBtn = box.querySelector('[data-role="s-clear-map"]');
      if (mapBtn) {
        mapBtn.addEventListener("click", () => {
          confirm(`${NAME} · 清空关联记录`,
            "插件会忘记「哪篇文档发成了哪篇博文」,对这些文档再发布会新建一篇,博客园上出现重复博文。" +
            "博客园上已有的博文不会被删除。确定清空吗?",
            () => {
              this.data.mappings = {};
              this._journalAppend({ type: "mappings-clear", plat: "cnblogs" });
              this._flushSave();
              showMessage(`${NAME}:已清空关联记录,再发布会新建博文`);
              this._paintSetMain();
            });
        });
      }
    }

    /* —— Hexo 分类的接线:文本框 / 开关 / 分段选择 / 路径检测 / 清空记录 ——
       文本框统一走 data-text-key,改完即存(和开关一样,面板上没有保存按钮) */
    /* 「常驻属性」列表的接线:行内输入边打边存,增删立刻重画 ——
       标题旁那个「(N 条)」只在失焦时刷,免得打字过程中重画丢焦点 */
    _wireFixedAttrs(box) {
      const list = box && box.querySelector('[data-role="attr-list"]');
      if (!list) return;
      const rows = () => {
        if (!Array.isArray(this.data.hexoFixedAttrs)) this.data.hexoFixedAttrs = [];
        return this.data.hexoFixedAttrs;
      };
      const softSave = () => {
        if (this._textTimer) clearTimeout(this._textTimer);
        this._textTimer = setTimeout(() => {
          this._textTimer = null;
          this._flushSave();
        }, 300);
      };
      const refreshNote = () => {
        const item = box.querySelector('[data-set-item][data-key="hexoFixedAttrs"]');
        const note = item && item.querySelector(".LightgardenSetItem__note");
        if (!note) return;
        const n = fixedAttrRows(this.data).length;
        note.textContent = n ? `(${n} 条)` : "(空)";
      };

      list.querySelectorAll('[data-role="attr-key"], [data-role="attr-val"]').forEach((el) => {
        const idx = Number(el.getAttribute("data-idx") || 0);
        const isKey = el.getAttribute("data-role") === "attr-key";
        const apply = (immediate) => {
          const arr = rows();
          if (!arr[idx] || typeof arr[idx] !== "object") arr[idx] = { key: "", value: "" };
          const value = el.value.trim();
          const field = isKey ? "key" : "value";
          if (String(arr[idx][field] || "") === value) return;
          arr[idx][field] = value;
          if (immediate) this._flushSave();
          else softSave();
        };
        el.addEventListener("input", () => apply(false));
        el.addEventListener("blur", () => { apply(true); refreshNote(); });
        el.addEventListener("keydown", (e) => {
          if (e.key === "Enter") { e.preventDefault(); el.blur(); }
        });
      });

      const add = list.querySelector('[data-role="attr-add"]');
      if (add) {
        add.addEventListener("click", () => {
          rows().push({ key: "", value: "" });
          this._flushSave();
          this._paintSetMain();
          /* 重画后光标落到新加的那一行,直接就能打字 */
          const inputs = box.querySelectorAll('[data-role="attr-key"]');
          const last = inputs[inputs.length - 1];
          if (last) last.focus();
        });
      }

      list.querySelectorAll('[data-role="attr-del"]').forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = Number(btn.getAttribute("data-idx") || 0);
          rows().splice(idx, 1);
          this._flushSave();
          this._paintSetMain();
        });
      });
    }

    _wirePaneHexo(box) {
      box.querySelectorAll("[data-text-key]").forEach((el) => {
        const key = el.dataset.textKey;
        /* 边打边存:只挂 change 的话,change 要等失焦才触发 ——
           输入完直接刷新/关掉思源,值就没了(用户就是这么丢的博客根目录)。
           打字中途一晃神就有 300ms 的停顿,足够把值落盘 */
        const soft = () => {
          if (this._textTimer) clearTimeout(this._textTimer);
          this._textTimer = setTimeout(() => {
            this._textTimer = null;
            this._flushSave();
          }, 300);
        };
        const apply = (immediate) => {
          const value = el.value.trim();
          if (this.data[key] === value) return;
          this.data[key] = value;
          if (immediate) this._flushSave();
          else soft();
        };
        el.addEventListener("input", () => apply(false));
        el.addEventListener("change", () => apply(true));
        el.addEventListener("blur", () => apply(true));
        el.addEventListener("keydown", (e) => {
          if (e.key === "Enter") { e.preventDefault(); el.blur(); }
        });
      });

      ["hexoAutoDeploy", "hexoKeepFolder", "hexoFixedAttrsOn"].forEach((key) => {
        const input = box.querySelector(`[data-role="t-${key}"]`);
        if (!input) return;
        input.addEventListener("change", () => {
          this.data[key] = input.checked;
          this._flushSave();
          /* 常驻属性那一块的显示状态跟着开关走,重画一次让列表变灰 / 恢复 */
          if (key === "hexoFixedAttrsOn") this._paintSetMain();
        });
      });

      /* 常驻属性的行内编辑(属性名 / 值 / 删除 / 新增) */
      this._wireFixedAttrs(box);

      /* 分段控件:改完即存,重画一次让胶囊高亮跟上 */
      box.querySelectorAll("[data-seg-key]").forEach((input) => {
        input.addEventListener("change", () => {
          this.data[input.getAttribute("data-seg-key")] = input.value;
          this._flushSave();
          this._paintSetMain();
        });
      });
      /* 自绘下拉(选项文字长的设置项用它) */
      this._wireSelects(box);

      /* 路径检测:一次性把「根目录存不存在 / 是不是 Hexo 站点 / 文章目录 / 部署脚本」
         都验一遍,结论直接铺在这一项的说明位置上 —— 比弹一串消息好读 */
      const checkBtn = box.querySelector('[data-role="s-hexo-check"]');
      if (checkBtn) {
        checkBtn.addEventListener("click", async () => {
          checkBtn.disabled = true;
          const res = await hexoCheckEnv(this.data);
          checkBtn.disabled = false;
          const row = box.querySelector('[data-set-item][data-key="hexoRoot"]');
          const desc = row && row.querySelector(".LightgardenSetItem__desc");
          if (desc) {
            desc.innerHTML = res.items.map((item) =>
              `<div class="LightgardenCheckLine${item.ok ? "" : " LightgardenCheckLine--bad"}">` +
              `${lgIcon(item.ok ? "iconCheck" : "iconClose")}<span>${escHtml(item.text)}</span></div>`
            ).join("");
          }
          const bad = res.items.filter((item) => !item.ok).length;
          showMessage(`${NAME}:${bad ? `有 ${bad} 处需要检查,结果就在「博客根目录」那一项下面` : "路径检查通过"}`);
        });
      }

      const clearBtn = box.querySelector('[data-role="s-clear-hexo-map"]');
      if (clearBtn) {
        clearBtn.addEventListener("click", () => {
          confirm(`${NAME} · 清空文章文件记录`,
            "插件会忘记「哪篇文档写成了哪个 .md 文件」,再发布会当成一篇新文章处理。" +
            "博客仓库里已有的文件不会被删除。确定清空吗?",
            () => {
              this.data.hexoMappings = {};
              this._journalAppend({ type: "mappings-clear", plat: "hexo" });
              this._flushSave();
              showMessage(`${NAME}:已清空文章文件记录`);
              this._paintSetMain();
            });
        });
      }

      /* 浏览器访问内核 / 移动端:这一整分类都用不了,直接在面板上说清楚 */
      if (!hexoNodeEnv()) {
        const firstGroup = box.querySelector(".LightgardenSetGroup");
        if (firstGroup) {
          firstGroup.insertAdjacentHTML("afterbegin", `
            <div class="LightgardenSetNotice">
              ${lgIcon("iconTriangleAlert")}
              <span>当前环境读不到本地文件能力,Hexo 发布用不了 —— 请在思源桌面端使用。</span>
            </div>`);
        }
      }
    }

    /* —— 搜索过滤:隐藏无命中的设置项 / 分组 / 分类 ——
       与轻语同一口径:标题 + 说明参与匹配;当前分类没有命中项时自动跳到
       第一个命中的分类,清空搜索再回到搜索前那个分类。
       IME 合成期间不处理 input,否则中文输入法会被反复重画打断(只看到拼音看不到候选词)。 */
    _wireSetSearch() {
      const input = this._ui.root && this._ui.root.querySelector('[data-role="set-search"]');
      if (!input) return;
      input.value = this._ui.settingFilter || "";
      let composing = false;
      input.addEventListener("compositionstart", () => { composing = true; });
      input.addEventListener("compositionend", () => { composing = false; this._setSettingFilter(input.value); });
      input.addEventListener("input", () => { if (!composing) this._setSettingFilter(input.value); });
    }

    _setSettingFilter(raw) {
      const val = String(raw == null ? "" : raw);
      const prev = this._settingFilter();
      this._ui.settingFilter = val;
      const f = this._settingFilter();
      if (f && !prev) this._ui.settingPre = this._settingPane();
      if (!f) {
        /* 清空搜索:搜索期间手动点过分类就尊重那个选择,否则回到搜索前那个分类 */
        if (!this._ui.settingPicked && this._ui.settingPre) this._ui.settingPane = this._ui.settingPre;
        this._ui.settingPre = null;
        this._ui.settingPicked = false;
        this._paintSetCats();
        this._paintSetMain();
        return;
      }
      /* 当前分类没命中 → 跳到第一个命中的分类(用户刚手动点过就不抢) */
      const cur = this._settingPaneDef();
      if (!this._paneHasMatch(cur) && !this._ui.settingPicked) {
        const first = SETTING_PANES.find((p) => this._paneHasMatch(p));
        if (first) {
          this._ui.settingPane = first.key;
          this._ui.settingPicked = false;
          this._paintSetMain();
        }
      }
      this._paintSetCats();
      this._applySettingFilter();
    }

    /* 只翻 hidden,不重建 DOM —— 搜索时输入框不丢焦点、光标不跳 */
    _applySettingFilter() {
      const main = this._ui.root && this._ui.root.querySelector('[data-role="set-main"]');
      if (!main) return;
      const f = this._settingFilter();
      main.querySelectorAll("[data-set-item]").forEach((el) => {
        el.hidden = !!f && String(el.dataset.search || "").indexOf(f) < 0;
      });
      /* 组内一个都没命中就把整张卡片收起来(与轻语一致) */
      main.querySelectorAll(".LightgardenSetGroup").forEach((g) => {
        const any = [...g.querySelectorAll("[data-set-item]")].some((el) => !el.hidden);
        g.hidden = !any;
      });
    }

    /* —— 登录弹窗:粘贴 PAT → 验证 → 保存 ——
       设置页只留一行账号状态,访问令牌不再直接暴露在面板上;
       参考轻语的 Flomo 登录:居中头像 + 单输入框 + 全宽主按钮,错误就地提示。 */
    _openLoginModal() {
      const user = this.data.user;
      const on = !!(user && user.displayName);
      const hasToken = !!this.data.pat;
      const endpoint = this.data.metaEndpoint || "";
      const username = this.data.metaUsername || "";

      const body = `
        <div class="LightgardenLogin">
          <div class="LightgardenLogin__avatar">
            ${on && user.avatar
              ? `<img src="${escHtml(fixUrl(user.avatar))}" alt="">`
              : `<span class="LightgardenLogin__glyph">${lgIcon("iconAccount")}</span>`}
          </div>
          <div class="LightgardenLogin__name">${escHtml(on ? (user.displayName || "未登录") : "未登录")}</div>
          <div class="LightgardenLogin__sub">
            ${on
              ? "已登录,可以开始发布文档了"
              : (hasToken ? "令牌已填,但还没连接成功 —— 点下面的按钮验证一次" : "填写 MetaWeblog 访问信息")}
          </div>

          <div class="LightgardenLogin__fields">
            <label class="LightgardenLogin__label">MetaWeblog 访问地址
              <input class="LightgardenInput" type="url" data-role="l-endpoint"
                     value="${escHtml(endpoint)}" placeholder="${escHtml(META_ENDPOINT_HINT)}"
                     autocomplete="url" spellcheck="false">
            </label>
            <label class="LightgardenLogin__label">用户名
              <input class="LightgardenInput" type="text" data-role="l-username"
                     value="${escHtml(username)}" placeholder="博客园 MetaWeblog 用户名"
                     autocomplete="username" spellcheck="false">
            </label>
            <label class="LightgardenLogin__label">MetaWeblog 访问令牌
              <div class="LightgardenLogin__field">
                <input class="LightgardenInput" type="password" data-role="l-pat"
                       value="${escHtml(this.data.pat)}" placeholder="粘贴 MetaWeblog 访问令牌"
                       autocomplete="off" spellcheck="false">
                <button class="LightgardenLogin__eye" type="button" data-role="l-pat-eye" title="显示 / 隐藏令牌">
                  ${lgIcon("iconEye")}
                </button>
              </div>
            </label>
          </div>

          <div class="LightgardenVerifyTip LightgardenLogin__tip" data-role="l-tip" hidden></div>

          <button class="LightgardenBtn LightgardenBtn--primary LightgardenBtn--big LightgardenLogin__submit" type="button" data-role="l-submit">
            ${lgIcon("iconShieldCheck")}连接博客园
          </button>

          <div class="LightgardenLogin__hint">
            访问地址形如 ${escHtml(META_ENDPOINT_HINT)},在${lgLink(META_SETTINGS_URL, "博客园设置页")}里可以看到;用户名与访问令牌也在那一页生成。
          </div>
          <div class="LightgardenLogin__hint">
            访问令牌只保存在你的思源工作空间里,不会上传到任何地方;发布与上传图片都靠它,所以请确认它有随笔的读写权限。
          </div>
        </div>`;

      this._openModal({
        title: "连接博客园",
        modalClass: "LightgardenModal--login",
        bodyHtml: body,
        onMount: (mask, close) => {
          const endpointInput = mask.querySelector('[data-role="l-endpoint"]');
          const usernameInput = mask.querySelector('[data-role="l-username"]');
          const tokenInput = mask.querySelector('[data-role="l-pat"]');
          const eyeBtn = mask.querySelector('[data-role="l-pat-eye"]');
          const tipBox = mask.querySelector('[data-role="l-tip"]');
          const submit = mask.querySelector('[data-role="l-submit"]');

          const setTip = (html, ok) => {
            if (!html) { tipBox.hidden = true; tipBox.innerHTML = ""; return; }
            tipBox.hidden = false;
            tipBox.className = `LightgardenVerifyTip LightgardenLogin__tip ${ok ? "LightgardenVerifyTip--ok" : "LightgardenVerifyTip--err"}`;
            tipBox.innerHTML = html;
          };

          eyeBtn.addEventListener("click", () => {
            const showing = tokenInput.type === "text";
            tokenInput.type = showing ? "password" : "text";
            eyeBtn.innerHTML = lgIcon(showing ? "iconEye" : "iconEyeoff");
          });

          const saveDraft = () => {
            this.data.metaEndpoint = normalizeMetaEndpoint(endpointInput.value);
            this.data.metaUsername = String(usernameInput.value || "").trim();
            this.data.pat = sanitizeMetaToken(tokenInput.value);
            this.saveDataSoon();
            setTip("");
          };
          [endpointInput, usernameInput, tokenInput].forEach((input) => input.addEventListener("input", saveDraft));
          [endpointInput, usernameInput, tokenInput].forEach((input) => input.addEventListener("keydown", (e) => {
            if (e.key === "Enter") { e.preventDefault(); submit.click(); }
          }));

          submit.addEventListener("click", async () => {
            const auth = metaAuth({
              endpoint: endpointInput.value,
              username: usernameInput.value,
              token: tokenInput.value,
            });
            endpointInput.value = auth.endpoint;
            usernameInput.value = auth.username;
            tokenInput.value = auth.token;
            if (!auth.endpoint || !auth.username || !auth.token) {
              const missing = !auth.endpoint ? "访问地址" : (!auth.username ? "用户名" : "访问令牌");
              setTip(`${lgIcon("iconTriangleAlert")}<span>还没填 MetaWeblog ${missing}</span>`);
              (!auth.endpoint ? endpointInput : (!auth.username ? usernameInput : tokenInput)).focus();
              return;
            }

            submit.disabled = true;
            submit.innerHTML = `<span class="LightgardenSpinner LightgardenSpinner--btn"></span>验证中`;
            setTip("");
            try {
              this.data.metaEndpoint = auth.endpoint;
              this.data.metaUsername = auth.username;
              this.data.pat = auth.token;
              this._flushSave();
              const { user: me } = await cnbUserInfoSmart(auth);
              this._applyUser(me);
              /* 账号换了(或多博客切换)分类 / 标签清单要重新拉一次 */
              this._ui.cats = []; this._ui.catsFailed = false;
              this._ui.tags = []; this._ui.tagsFailed = false;
              this._flushSave();
              this._paintAccount();
              setTip(`${lgIcon("iconCheck")}<span>连接成功:${escHtml(me.displayName || auth.username)}${me.blogApp ? `(博客地址 ${escHtml(me.blogApp)})` : ""},现在可以发布文档了</span>`, true);
              showMessage(`${NAME}:连接成功,你好 ${me.displayName || auth.username}`);
              submit.disabled = false;
              submit.innerHTML = `${lgIcon("iconShieldCheck")}连接博客园`;
              close();
              this._switchView("settings");
              return;
            } catch (e) {
              if (e.authFailed) {
                const probe = await cnbProbeApi(auth);
                if (!probe.reachable) {
                  setTip(`${lgIcon("iconTriangleAlert")}<span><b>连接不上 MetaWeblog 服务</b>(${escHtml(probe.err)})请检查网络或代理设置后重试一次</span>`);
                } else {
                  setTip(`${lgIcon("iconTriangleAlert")}<span><b>能连上 MetaWeblog,但令牌没被接受</b>请把地址 / 用户名 / 令牌对着博客园设置页再核一遍,确认这个令牌有随笔的读写权限</span>`);
                }
                showMessage(`${NAME}:登录失败,请核对 MetaWeblog 地址、用户名与访问令牌`, "error");
              } else {
                setTip(`${lgIcon("iconTriangleAlert")}<span>登录失败:${escHtml(errText(e))}</span>`);
                showMessage(`${NAME}:登录失败 —— ${errText(e)}`, "error");
              }
              submit.disabled = false;
              submit.innerHTML = `${lgIcon("iconShieldCheck")}连接博客园`;
            }
          });

          setTimeout(() => {
            try {
              (endpointInput.value ? tokenInput : endpointInput).focus();
              (endpointInput.value ? tokenInput : endpointInput).select();
            } catch (e) { /* ?? */ }
          }, 30);
        },
      });
    }

    _needPat() {
      showMessage(`${NAME}:请先登录博客园`, "error");
      this._switchView("settings");
      this._openLoginModal();
    }

    /* 验证 MetaWeblog 令牌(启动时静默补验证也用它) */
    /* 服务器返回的账号信息覆盖到 data.user。头像要特殊照顾:
       开放接口不一定给(401 就没了),而它可能是用户手动填过或上次抓到的 ——
       新结果里没有头像时保留旧的,别把已经显示出来的头像又抹掉 */
    _applyUser(user) {
      const prev = this.data.user || {};
      if (user && !user.avatar && prev.avatar) user.avatar = prev.avatar;
      this.data.user = user;
      return user;
    }

    async _verifyPat() {
      const { user } = await cnbUserInfoSmart(this._metaAuth());
      this._applyUser(user);
      this.saveDataSoon();
      if (this._ui.root) {
        this._paintAccount();
        if (this._ui.view === "settings") this._switchView("settings");
      }
      return user;
    }
    /* ============================================================
     * 侧栏 Dock：博客数据（source/_data 的 yaml）
     *
     * 这一块只干一件事：把博客里那几份 yml 数据文件做成能改的表单。
     * 三条硬规矩 ——
     *   1. 必须先「导入」才编辑：面板不认识的文件不去猜、不去建，
     *      数据以磁盘上那份 yml 为真源，不是插件另存一份；
     *   2. 保存只改真正动过的那几个字节，注释和排版先留着（见 ymlWrite）；
     *   3. 改完能就地发布：保存 → 在博客根目录跑部署命令，日志就打在面板里。
     * ============================================================ */

    _ymlState() {
      if (!this._yml) {
        this._yml = {
          /* 编辑全在内存里，pending 记「还没写进文件」的那几笔：
             新条目 / 老条目上后加的字段 / 要删的行区间 / 列表里新加的行 */
          file: "", text: "", doc: null, reg: null, error: "",
          pending: { items: [], keys: [], drops: [], seqItems: [] },
          editingItem: null, focusField: "", publishing: false,
        };
      }
      if (!this._yml.compose) {
        this._yml.compose = { text: "", tags: [], images: [] };
      }
      if (!this.data.blogYaml || typeof this.data.blogYaml !== "object") {
        this.data.blogYaml = { files: [], active: "" };
      }
      if (!Array.isArray(this.data.blogYaml.files)) this.data.blogYaml.files = [];
      if (typeof this.data.blogYaml.active !== "string") this.data.blogYaml.active = "";
      return this._yml;
    }

    /* source/_data 的绝对路径；根目录没填 / 非桌面端时给空 */
    _ymlDir() {
      const root = String(this.data.hexoRoot || "").trim();
      const env = hexoNodeEnv();
      if (!root || !env) return "";
      return joinPath(env.path, root, "source", "_data");
    }

    /* 扫目录，给导入面板用 */
    _ymlScan() {
      const env = hexoNodeEnv();
      if (!env) return { ok: false, reason: "当前环境读不到本地文件 —— 请在思源桌面端使用" };
      const root = String(this.data.hexoRoot || "").trim();
      if (!root) return { ok: false, reason: "还没填博客根目录：设置 → Hexo → 博客根目录" };
      const dir = joinPath(env.path, root, "source", "_data");
      if (!env.fs.existsSync(dir)) return { ok: false, reason: `找不到目录：${joinPath(env.path, root, "source", "_data")}` };
      let names = [];
      try {
        names = env.fs.readdirSync(dir).filter((n) => n === YML_ONLY_FILE);
      } catch (e) {
        return { ok: false, reason: `读目录失败：${errText(e)}` };
      }
      const files = names.sort().map((n) => {
        let size = 0;
        try { size = env.fs.statSync(joinPath(env.path, dir, n)).size; } catch (e) { /* 拿不到就算了 */ }
        return { name: n, size: size };
      });
      return { ok: true, dir: dir, files: files };
    }

    /* ============================================================
     * 视图四：博客数据 · 碎碎念（lumina.yml 的 notes）
     *
     * 编辑全部留在内存里，点「发布到 Hexo」才写回 yml ——
     * 边打字边落盘太容易手滑改坏线上数据，而且 yml 一脏，博客构建就跟着变。
     * 所以这里维护一份 pending（新条目 / 后加的字段 / 删掉的行区间 / 列表新行），
     * 发布时一次性用 ymlWrite 贴回原文，注释与排版照旧保留。
     * ============================================================ */

    /* ---------- 骨架 ---------- */

    _renderYamlView(main) {
      this._clearModals();
      this._ymlCloseMenu();
      main.innerHTML = `
        <div class="LightgardenView LightgardenYml">
          <div data-role="yml-compose"></div>
          <div class="LightgardenYml__form" data-role="yml-body"></div>
        </div>`;

      this._ymlEl = main;
      if (!main.dataset.ymlWired) {
        main.dataset.ymlWired = "1";
        main.addEventListener("input", (ev) => this._ymlOnEdit(ev));
        main.addEventListener("change", (ev) => this._ymlOnEdit(ev));
        main.addEventListener("click", (ev) => this._ymlOnAction(ev));
        main.addEventListener("keydown", (ev) => this._ymlOnKey(ev));
      }

      const files = this.data.blogYaml.files;
      const want = files.includes(this.data.blogYaml.active) ? this.data.blogYaml.active : files[0];
      if (!want) {
        this._ymlPaint();
        return;
      }
      if (this._ymlState().file === want && this._ymlState().doc) {
        this._ymlPaintCompose();
        this._ymlPaint();
        return;
      }
      this._ymlLoad(want);
    }

    _ymlPaint() {
      if (!this._ymlEl) return;
      const top = this._ymlEl.scrollTop;
      this._ymlPaintList();
      this._ymlEl.scrollTop = top;
      const st = this._ymlState();
      if (st.focusField) {
        const want = st.focusField;
        st.focusField = "";
        const hit = this._ymlEl.querySelector(
          `.LightgardenYml__note--editing [data-field="${want}"] input, .LightgardenYml__note--editing [data-field="${want}"] textarea`
        );
        if (hit && typeof hit.focus === "function") hit.focus();
      }
    }

    _ymlPaintList() {
      const box = this._ymlEl.querySelector('[data-role="yml-body"]');
      if (!box) return;
      const st = this._ymlState();
      const files = this.data.blogYaml.files;

      if (!files.length) {
        box.innerHTML = `<div class="LightgardenYml__card LightgardenYml__empty">
            ${lgIcon("iconTag", "LightgardenEmpty__icon")}
            <div class="LightgardenYml__emptyTitle">还没导入 lumina.yml</div>
            <div class="LightgardenYml__hint">去 <b>设置 → 说说设置</b> 里点一下「导入」，之后这一页就能直接写碎碎念。</div>
          </div>`;
        return;
      }
      if (!st.file) { box.innerHTML = `<div class="LightgardenYml__hint">去「设置 → 说说设置」导入 lumina.yml。</div>`; return; }
      if (st.error) { box.innerHTML = `<div class="LightgardenYml__card LightgardenYml__err">${escHtml(st.error)}</div>`; return; }
      if (!st.doc) { box.innerHTML = `<div class="LightgardenYml__hint">正在读取…</div>`; return; }
      if (!st.doc.ok) {
        box.innerHTML = `<div class="LightgardenYml__card LightgardenYml__err">这份文件解析不了，为避免写坏，这里不提供编辑：<br>${escHtml(st.doc.error)}</div>`;
        return;
      }
      const reg = { nodes: new Map(), items: new Map(), seqs: new Map(), seqMeta: new Map(), n: 0, d: 0, s: 0 };
      st.reg = reg;
      box.innerHTML = ymlFormHtml(st.doc, reg, { editingItem: st.editingItem });
    }

    /* ---------- 输入区 ---------- */

    _ymlPaintCompose(focusText) {
      if (!this._ymlEl) return;
      const box = this._ymlEl.querySelector('[data-role="yml-compose"]');
      if (!box) return;
      const st = this._ymlState();
      if (!this.data.blogYaml.files.length || !st.doc || !st.doc.ok) { box.innerHTML = ""; return; }
      box.innerHTML = ymlComposerHtml(st.compose);
      if (focusText) {
        const ta = box.querySelector('[data-role="yml-compose-text"]');
        if (ta && typeof ta.focus === "function") ta.focus();
      }
    }

    _ymlComposeSend() {
      const st = this._ymlState();
      const text = String(st.compose.text || "").trim();
      if (!text) { showMessage(`${NAME}:先写点什么`, "error"); return; }
      const seq = this._ymlNotesSeq();
      if (!seq) { showMessage(`${NAME}:这个文件里没有 notes 列表`, "error"); return; }
      const indent = seq.indent == null ? 2 : seq.indent;
      const firstDisk = (seq.items || []).find((it) => it.line != null);
      const anchor = firstDisk ? firstDisk.line : (seq.line == null ? 0 : seq.line + 1);
      const node = this._ymlNoteFromCompose(text);
      seq.items = seq.items || [];
      seq.items.unshift({ node: node, line: null, endLine: null });
      st.pending.items.push({ itemNode: node, at: anchor, indent: indent });
      st.compose = this._ymlEmptyCompose();
      this._ymlPaintCompose(true);
      this._ymlPaintList();
      /* 加完就落盘：他要求「点添加时 yml 里就该有这条」 */
      this._ymlFlush();
    }

    _ymlNoteFromCompose(text) {
      const st = this._ymlState();
      const entries = [];
      const mk = (key, value) => ({ key: key, keyLine: null, value: ymlEmptyScalar(value) });
      /* 输入区没有日期控件（照轻语那套），时间是「发出去的那一刻」；
         想改成别的时间就点卡片右上角 → 编辑 */
      entries.push(mk("date", fmtYmdHms(new Date()).slice(0, 16)));
      entries.push(mk("content", text));
      const loc = String(st.compose.location || "").trim();
      if (loc) entries.push(mk("location", loc));
      const tags = (st.compose.tags || []).filter(Boolean);
      if (tags.length) {
        entries.push({
          key: "tags", keyLine: null,
          value: { kind: "seq", items: tags.map((t) => ({ node: ymlEmptyScalar(t), line: null, endLine: null })), line: null, endLine: null, indent: 6 },
        });
      }
      const images = (st.compose.images || []).filter(Boolean).map((it) => (it && it.url ? it.url : it));
      if (images.length) {
        entries.push({
          key: "images", keyLine: null,
          value: { kind: "seq", items: images.map((u) => ({ node: ymlEmptyScalar(u), line: null, endLine: null })), line: null, endLine: null, indent: 6 },
        });
      }
      return { kind: "map", entries: entries, line: null, endLine: null, indent: 4 };
    }

    /* 输入区里那个「加标签 / 加图片」的展开行 */
    _ymlComposeRow(kind) {
      const st = this._ymlState();
      const row = this._ymlEl.querySelector('[data-role="yml-compose-row"]');
      if (!row) return;
      if (row.dataset.kind === kind) {
        row.innerHTML = "";
        row.dataset.kind = "";
        return;
      }
      row.dataset.kind = kind;
      const ph = kind === "location" ? "地点，例如 安庆" : "标签，多个用逗号隔开";
      const icon = kind === "location" ? "iconGlobe" : "iconTag";
      row.innerHTML = `<span class="LightgardenYml__rowGlyph">${lgIcon(icon)}</span>
        <input class="LightgardenInput" data-role="yml-compose-rowinput" placeholder="${escHtml(ph)}" spellcheck="false">
        <button type="button" class="LightgardenYml__miniBtn" data-role="yml-compose-row-ok">添加</button>
        <button type="button" class="LightgardenYml__miniBtn" data-role="yml-compose-row-cancel">取消</button>`;
      const inp = row.querySelector('[data-role="yml-compose-rowinput"]');
      if (inp && typeof inp.focus === "function") inp.focus();
      void st;
    }

    _ymlComposeRowOk() {
      const st = this._ymlState();
      const row = this._ymlEl.querySelector('[data-role="yml-compose-row"]');
      if (!row) return;
      const kind = row.dataset.kind;
      const inp = row.querySelector('[data-role="yml-compose-rowinput"]');
      const val = String((inp && inp.value) || "").trim();
      if (!val) return;
      if (kind === "location") {
        st.compose.location = val;
      } else if (kind === "tag") {
        val.split(/[,，、\s]+/).forEach((t) => {
          const v = t.replace(/^#+/, "").trim();
          if (v && st.compose.tags.indexOf(v) < 0) st.compose.tags.push(v);
        });
      } else if (kind === "image") {
        val.split(/\s+/).forEach((u) => {
          if (u && st.compose.images.indexOf(u) < 0) st.compose.images.push(u);
        });
      }
      row.innerHTML = "";
      row.dataset.kind = "";
      this._ymlPaintCompose(true);
    }

    /* 选本地图片：桌面端能直接从磁盘选，字节先留在内存里，
       真正的上传放到「发布」那一步按 Hexo 的「本地图片处理」设置走 */
    _ymlPickComposeImages() {
      const st = this._ymlState();
      const inp = document.createElement("input");
      inp.type = "file";
      inp.accept = "image/png,image/jpeg,image/webp,image/gif,image/avif";
      inp.multiple = true;
      inp.addEventListener("change", async () => {
        const files = inp.files ? Array.from(inp.files) : [];
        if (!files.length) return;
        /* 选完就按「本地图片处理」那条设置传掉，拿到的是最终地址 ——
           数据里只存真实链接，不会留下 blob: 这种临时地址 */
        showMessage(`${NAME}:正在处理 ${files.length} 张图片…`);
        for (const f of files) {
          try {
            const img = await readPickedImageFile(f);
            const url = await uploadCoverImage(this, img, () => {}, "图片");
            st.compose.images.push({ url: url, name: img.name });
          } catch (e) {
            showMessage(`${NAME}:图片「${f.name}」没传上去 —— ${errText(e)}`, "error");
          }
        }
        this._ymlPaintCompose(true);
      });
      inp.click();
    }

    /* 发布前把 blob: 占位换成真地址。返回 false 表示有图没处理成功，此时不写 yml */
    /* 兜底清理：blob: 是浏览器里的临时地址，博客上根本打不开。
       正常流程里选图时就已经换成真实链接了，走到这儿说明是老数据或手工粘进来的，
       直接从列表里剔掉并告警 —— 宁可少一张图，也不能往数据文件里写废地址。 */
    _ymlDropBrokenImages(log) {
      const st = this._ymlState();
      let dropped = 0;
      const seq = this._ymlNotesSeq();
      if (!seq) return 0;
      (seq.items || []).forEach((it) => {
        const e = ymlEntryOf(it.node, "images");
        if (!e || !e.value || e.value.kind !== "seq") return;
        const keep = [];
        const doomed = [];
        (e.value.items || []).forEach((img) => {
          const v = String(img.node && img.node.value != null ? img.node.value : "");
          if (/^(blob:|local:)/.test(v)) { dropped++; doomed.push(img); } else if (v) { keep.push(img); }
        });
        if (!doomed.length) return;
        if (!keep.length) {
          /* 整块都废：只记「键 + 它的子项」这一个区间 —— 之前既记单行又记整块，
             两个区间重叠，倒序删时行号错位，会把下一条的内容也删掉 */
          if (e.keyLine != null) {
            st.pending.drops.push({
              line: e.keyLine,
              endLine: e.value.endLine == null ? e.keyLine : e.value.endLine,
              exact: true,
            });
          }
          it.node.entries = it.node.entries.filter((x) => x !== e);
          return;
        }
        doomed.forEach((img) => {
          if (img.line != null) st.pending.drops.push({ line: img.line, endLine: img.line, exact: true });
        });
        e.value.items = keep;
      });
      if (dropped) {
        log(`有 ${dropped} 张图片是本地临时地址（博客上打不开），已从数据里去掉，请重新添加`, "warn");
        showMessage(`${NAME}:${dropped} 张图片链接无效，已移除，请重新选图`, "error");
      }
      return dropped;
    }

    _ymlComposeDrop(url) {
      const st = this._ymlState();
      st.compose.images = (st.compose.images || []).filter((it) => (it && it.url ? it.url : it) !== url);
      this._ymlPaintCompose(true);
    }

    _ymlComposeUntag(tag) {
      const st = this._ymlState();
      st.compose.tags = (st.compose.tags || []).filter((t) => t !== tag);
      this._ymlPaintCompose(true);
    }

    _ymlEmptyCompose() {
      return { text: "", tags: [], images: [], location: "" };
    }

    /* ---------- 读写 ---------- */

    _ymlNotesSeq() {
      const st = this._ymlState();
      const root = st.doc && st.doc.ok ? st.doc.root : null;
      if (!root) return null;
      if (root.kind === "seq") return root;
      const e = root.entries && root.entries.find((x) => x.key === "notes");
      return e && e.value && e.value.kind === "seq" ? e.value : null;
    }

    _ymlLoad(file) {
      const st = this._ymlState();
      const env = hexoNodeEnv();
      const dir = this._ymlDir();
      st.error = "";
      if (!env) { st.error = "当前环境读不到本地文件 —— 请在思源桌面端使用"; st.doc = null; this._ymlPaint(); return; }
      if (!dir) { st.error = "还没填博客根目录：设置 → Hexo → 博客根目录"; st.doc = null; this._ymlPaint(); return; }
      try {
        const text = String(env.fs.readFileSync(joinPath(env.path, dir, file), "utf8"));
        st.file = file;
        st.text = text;
        st.doc = ymlParse(text);
        st.pending = { items: [], keys: [], drops: [], seqItems: [] };
        st.editingItem = null;
        if (!st.compose) st.compose = this._ymlEmptyCompose();
        if (this.data.blogYaml.active !== file) {
          this.data.blogYaml.active = file;
          this.saveDataSoon();
        }
      } catch (e) {
        st.file = file;
        st.doc = null;
        st.text = "";
        st.error = `读不到 ${file}：${errText(e)}`;
      }
      this._ymlPaintCompose();
      this._ymlPaint();
    }

    /* 只算「还没写进文件」的改动 */
    _ymlDirty() {
      const st = this._ymlState();
      const p = st.pending || {};
      let n = (p.items || []).length + (p.keys || []).length + (p.drops || []).length + (p.seqItems || []).length;
      if (st.doc && st.doc.ok) {
        ymlWalkScalars(st.doc.root, (nd) => {
          if (nd.line == null || nd.readonly || nd.multi) return;
          if (ymlScalarText(nd.value, nd) !== nd.raw) n++;
        });
      }
      return n;
    }

    /* pending → ymlWrite 的补丁 */
    _ymlPendingOps() {
      const st = this._ymlState();
      const p = st.pending || {};
      const addLines = [];

      /* ① 新条目：整块生成，全部插在同一个锚点上（新的在上，所以按数组顺序拼） */
      if ((p.items || []).length) {
        const first = p.items[0];
        const lines = [];
        p.items.forEach((x) => {
          ymlItemLines(x.itemNode, x.indent).forEach((l) => lines.push(l));
          /* 条目之间留一行空行 —— 文件里本来就是这么排的，
             不留的话新条目会紧贴下一条，看着挤 */
          lines.push("");
        });
        addLines.push({ at: first.at, lines: lines });
      }

      /* ② 给已有条目补的字段：一条条目一次插入，接在它最后一行后面 */
      const byItem = new Map();
      (p.keys || []).forEach((x) => {
        if (!x.item || x.item.line == null) return;
        if (!byItem.has(x.item)) byItem.set(x.item, []);
        byItem.get(x.item).push(x.key);
      });
      byItem.forEach((keys, item) => {
        const lines = [];
        const indent = item.node && item.node.indent != null ? item.node.indent : 4;
        keys.forEach((k) => {
          ymlFieldLines(k, ymlEntryOf(item.node, k), indent).forEach((l) => lines.push(l));
        });
        addLines.push({ at: item.endLine + 1, lines: lines });
      });

      /* ③ 列表里新加的一行（编辑态里点「添加」） */
      (p.seqItems || []).forEach((x) => {
        if (!x.item || !x.item.node) return;
        const pad = " ".repeat(x.indent == null ? 6 : x.indent);
        addLines.push({ at: x.at, lines: [`${pad}- ${ymlScalarText(x.item.node.value, null)}`] });
      });

      return { addLines: addLines, delItems: (p.drops || []).slice() };
    }

    /* 有改动就写回 yml，没改动直接返回 true。
       新增 / 删除 / 字段增删 / 编辑完成 之后都会走它 —— 文件始终是最新的，
       「发布到 Hexo」只负责部署这一步。 */
    _ymlFlush() {
      const st = this._ymlState();
      if (!st.file || !st.doc || !st.doc.ok) return false;
      if (!this._ymlDirty()) return true;
      return this._ymlWriteFile();
    }

    /* 把内存里的改动写回 yml。返回 true 表示盘上和内存已经一致 */
    _ymlWriteFile() {
      const st = this._ymlState();
      if (!st.file || !st.doc || !st.doc.ok) return false;
      const env = hexoNodeEnv();
      const dir = this._ymlDir();
      if (!env || !dir) { showMessage(`${NAME}:请在思源桌面端、并先填好博客根目录`, "error"); return false; }
      const abs = joinPath(env.path, dir, st.file);
      const scalars = [];
      ymlWalkScalars(st.doc.root, (nd) => { if (nd.line != null) scalars.push({ node: nd, value: nd.value }); });
      const ops = this._ymlPendingOps();
      let out;
      try {
        out = ymlWrite(st.text, { scalars: scalars, delItems: ops.delItems, addLines: ops.addLines });
      } catch (e) {
        showMessage(`${NAME}:拼不出新的 yml —— ${errText(e)}`, "error");
        return false;
      }
      if (out !== st.text) {
        try {
          env.fs.writeFileSync(abs, out, "utf8");
        } catch (e) {
          showMessage(`${NAME}:写入失败 —— ${errText(e)}`, "error");
          return false;
        }
        st.text = out;
        st.doc = ymlParse(out);
        this._ymlLog(`已写入 ${st.file}（${out.length} 字符）`, "ok");
      }
      st.pending = { items: [], keys: [], drops: [], seqItems: [] };
      st.editingItem = null;
      this._ymlPaintList();
      return true;
    }

    /* ---------- 交互 ---------- */

    _ymlOnEdit(ev) {
      const t = ev.target;
      if (!t || !t.dataset) return;
      const st = this._ymlState();

      /* 输入区 */
      if (t.dataset.role === "yml-compose-text") { st.compose.text = t.value; return; }
      if (t.dataset.role === "yml-compose-rowinput") return;

      if (t.dataset.role !== "yml-scalar") return;
      if (!st.reg) return;
      const node = st.reg.nodes.get(t.dataset.nid);
      if (!node) return;
      const kind = t.dataset.kind;
      if (kind === "num") node.value = t.value === "" ? null : Number(t.value);
      else if (kind === "bool") node.value = !!t.checked;
      else if (kind === "datetime") node.value = String(t.value || "").replace("T", " ");
      else if (kind === "date") node.value = String(t.value || "");
      else node.value = t.value;
      /* 阅读态上的日期/正文不用整页重绘，但卡片标题取自日期，改动后随手刷一下列表头 */
      if (!st.editingItem) this._ymlPaintList();
      /* 失焦（change）才写盘：打字过程中每敲一个键都碰一次文件没必要 */
      if (ev.type === "change") this._ymlFlush();
    }

    /* Ctrl/Cmd + Enter：直接把输入区那条发出去 */
    _ymlOnKey(ev) {
      const t = ev.target;
      if (!t || !t.dataset) return;
      if ((ev.key === "Enter" || ev.key === "NumpadEnter") && (ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        this._ymlComposeSend();
        return;
      }
      if (t.dataset.role === "yml-compose-rowinput" && ev.key === "Enter") {
        ev.preventDefault();
        this._ymlComposeRowOk();
      }
    }

    _ymlOnAction(ev) {
      const btn = ev.target && ev.target.closest ? ev.target.closest("[data-role]") : null;
      if (!btn || !this._ymlEl || !this._ymlEl.contains(btn)) return;
      const role = btn.dataset.role;
      if (role === "yml-reload") {
        this._ymlReload();
      } else if (role === "yml-publish") {
        this._ymlPublish();
      } else if (role === "yml-compose-send") {
        this._ymlComposeSend();
      } else if (role === "yml-compose-tag") {
        this._ymlComposeRow("tag");
      } else if (role === "yml-compose-img") {
        this._ymlPickComposeImages();
      } else if (role === "yml-compose-loc") {
        this._ymlComposeRow("location");
      } else if (role === "yml-compose-unloc") {
        this._ymlState().compose.location = "";
        this._ymlPaintCompose(true);
      } else if (role === "yml-compose-row-ok") {
        this._ymlComposeRowOk();
      } else if (role === "yml-compose-row-cancel") {
        const row = this._ymlEl.querySelector('[data-role="yml-compose-row"]');
        if (row) { row.innerHTML = ""; row.dataset.kind = ""; }
      } else if (role === "yml-compose-drop") {
        this._ymlComposeDrop(btn.dataset.url);
      } else if (role === "yml-compose-untag") {
        this._ymlComposeUntag(btn.dataset.tag);
      } else if (role === "yml-note-menu") {
        this._ymlNoteMenu(btn.dataset.did, btn);
      } else if (role === "yml-edit-done") {
        this._ymlState().editingItem = null;
        this._ymlPaintList();
        this._ymlFlush();
      } else if (role === "yml-add") {
        this._ymlAdd(btn.dataset.sid);
      } else if (role === "yml-del") {
        this._ymlDel(btn.dataset.did);
      }
    }

    /* 「⋯」菜单：自己画一个贴按钮的弹层。
       一开始用思源原生的 Menu，但在这套视图里反复出现「点了没反应」——
       原生菜单要挂 document 级的关闭监听，和 click 派发的时序纠缠不清。
       自绘之后层级、位置、关闭时机都握在自己手里，也不用赌内核版本。 */
    _ymlNoteMenu(did, anchor) {
      const st = this._ymlState();
      const item = st.reg && st.reg.items.get(did);
      if (!item || !item.node) return;
      const node = item.node;
      const has = (k) => !!ymlEntryOf(node, k);
      const pinned = !!ymlScalarOf(node, "pinned");

      const rows = [
        { icon: "iconPin", label: pinned ? "取消置顶" : "置顶", act: () => this._ymlTogglePin(did) },
        { icon: "iconClock", label: "修改时间", act: () => this._ymlEditTime(did) },
        { icon: "iconEdit", label: "修改内容", act: () => this._ymlEdit(did) },
        { sep: true },
        { icon: "iconGlobe", label: has("location") ? "修改地点" : "添加地点", act: () => this._ymlEditLocation(did) },
        { icon: "iconTag", label: has("tags") ? "修改标签" : "添加标签", act: () => this._ymlEditTags(did) },
      ];
      if (!has("images")) {
        rows.push({ icon: "iconImage", label: "添加图片", act: () => this._ymlAddKey(did, "images") });
      }
      rows.push({ sep: true });
      rows.push({ icon: "iconTrashcan", label: "删除这条", danger: true, act: () => this._ymlDel(did) });

      this._ymlCloseMenu();
      const box = document.createElement("div");
      box.className = "LightgardenYml__menu";
      box.innerHTML = rows.map((r, i) => (r.sep
        ? `<div class="LightgardenYml__menuSep"></div>`
        : `<button type="button" class="LightgardenYml__menuRow${r.danger ? " LightgardenYml__menuRow--danger" : ""}" data-idx="${i}">${lgIcon(r.icon)}<span>${escHtml(r.label)}</span></button>`)).join("");
      document.body.appendChild(box);

      /* 定位照轻语：先 fixed，向下放不下就翻上去；向左展开 120px，再夹进视口 */
      const rect = (anchor && anchor.getBoundingClientRect)
        ? anchor.getBoundingClientRect()
        : { left: 120, right: 148, top: 120, bottom: 148 };
      const mh = box.offsetHeight || 240;
      const mw = box.offsetWidth || 160;
      const vh = window.innerHeight || 800;
      const vw = window.innerWidth || 1280;
      box.style.top = (rect.bottom + 4 + mh > vh ? Math.max(4, rect.top - mh - 4) : rect.bottom + 4) + "px";
      let left = rect.left - 120;
      if (left + mw > vw - 4) left = vw - mw - 4;
      if (left < 4) left = 4;
      box.style.left = Math.round(left) + "px";

      box.querySelectorAll(".LightgardenYml__menuRow").forEach((btn) => {
        btn.addEventListener("click", () => {
          const row = rows[Number(btn.dataset.idx)];
          this._ymlCloseMenu();
          if (row && row.act) row.act();
        });
      });

      this._ymlMenuEl = box;
      /* 点外面关：延到下一帧再挂（否则触发本次菜单的那一下 click 会把它自己关掉），
         capture 阶段拦，侧栏 / 编辑区里的点击也能收到 */
      this._ymlMenuOff = (e) => {
        if (box.contains(e.target)) return;
        this._ymlCloseMenu();
      };
      this._ymlMenuEsc = (e) => { if (e.key === "Escape") this._ymlCloseMenu(); };
      setTimeout(() => {
        if (this._ymlMenuEl !== box) return;
        document.addEventListener("click", this._ymlMenuOff, true);
        document.addEventListener("keydown", this._ymlMenuEsc, true);
      }, 0);
      void st;
    }

    _ymlCloseMenu() {
      if (this._ymlMenuOff) {
        document.removeEventListener("click", this._ymlMenuOff, true);
        this._ymlMenuOff = null;
      }
      if (this._ymlMenuEsc) {
        document.removeEventListener("keydown", this._ymlMenuEsc, true);
        this._ymlMenuEsc = null;
      }
      if (this._ymlMenuEl) {
        if (typeof this._ymlMenuEl.remove === "function") this._ymlMenuEl.remove();
        else if (this._ymlMenuEl.parentNode) this._ymlMenuEl.parentNode.removeChild(this._ymlMenuEl);
      }
      this._ymlMenuEl = null;
    }

    /* 一个轻量的输入弹窗，改时间 / 地点 / 标签都用它 */
    _ymlPrompt(title, opts) {
      const o = opts || {};
      return new Promise((resolve) => {
        let decided = false;
        const done = (v) => { if (!decided) { decided = true; resolve(v); } };
        this._openModal({
          title: title,
          bodyHtml: `<div class="LightgardenYml__prompt">
              <input class="LightgardenInput" data-role="yml-prompt-input" type="${o.type || "text"}"
                     value="${escHtml(o.value || "")}" placeholder="${escHtml(o.placeholder || "")}" spellcheck="false">
              ${o.hint ? `<div class="LightgardenYml__hint">${escHtml(o.hint)}</div>` : ""}
            </div>`,
          footHtml: `<button type="button" class="LightgardenBtn LightgardenBtn--ghost LightgardenBtn--small" data-role="modal-close">取消</button>
            <button type="button" class="LightgardenBtn LightgardenBtn--primary LightgardenBtn--small" data-role="modal-ok">${escHtml(o.okText || "确定")}</button>`,
          stack: true,
          onMount: (mask) => {
            const inp = mask.querySelector('[data-role="yml-prompt-input"]');
            if (inp) setTimeout(() => { try { inp.focus(); if (inp.select) inp.select(); } catch (e) { /* 忽略 */ } }, 30);
          },
          onConfirm: (mask) => {
            const inp = mask.querySelector('[data-role="yml-prompt-input"]');
            done(inp ? String(inp.value || "") : "");
          },
          onClose: () => done(null),
        });
      });
    }

    /* 改时间：改完这条会按新时间重新排到对应位置（列表是按时间倒序画的） */
    async _ymlEditTime(did) {
      const st = this._ymlState();
      const item = st.reg && st.reg.items.get(did);
      if (!item) return;
      const cur = String(ymlScalarOf(item.node, "date") || "");
      const v = await this._ymlPrompt("修改时间", {
        type: "datetime-local",
        value: ymlToInputValue(cur),
        okText: "保存",
      });
      if (v == null) return;
      const val = String(v).replace("T", " ").slice(0, 16);
      if (!val) return;
      this._ymlSetScalarKey(did, "date", val);
      this._ymlPaintList();
      this._ymlFlush();
      showMessage(`${NAME}:时间已改，这条会排到对应位置`);
    }

    async _ymlEditLocation(did) {
      const st = this._ymlState();
      const item = st.reg && st.reg.items.get(did);
      if (!item) return;
      const cur = String(ymlScalarOf(item.node, "location") || "");
      const v = await this._ymlPrompt(cur ? "修改地点" : "添加地点", {
        value: cur,
        placeholder: "例如 安庆",
        okText: "保存",
      });
      if (v == null) return;
      const val = String(v).trim();
      if (!val) return;
      this._ymlSetScalarKey(did, "location", val);
      this._ymlPaintList();
      this._ymlFlush();
    }

    async _ymlEditTags(did) {
      const st = this._ymlState();
      const item = st.reg && st.reg.items.get(did);
      if (!item) return;
      const cur = ymlListOf(item.node, "tags");
      const v = await this._ymlPrompt(cur.length ? "修改标签" : "添加标签", {
        value: cur.join(", "),
        placeholder: "多个用逗号隔开",
        okText: "保存",
      });
      if (v == null) return;
      const list = String(v).split(/[,，、\s]+/).map((t) => t.replace(/^#+/, "").trim()).filter(Boolean);
      this._ymlSetListKey(did, "tags", list);
      this._ymlPaintList();
      this._ymlFlush();
    }

    /* 设置一个标量字段（没有就新加一个，顺带把待写记录记上） */
    _ymlSetScalarKey(did, key, value) {
      const st = this._ymlState();
      const item = st.reg && st.reg.items.get(did);
      if (!item || !item.node || item.node.kind !== "map") return;
      const node = item.node;
      const e = ymlEntryOf(node, key);
      if (e && e.value && e.value.kind === "scalar") {
        e.value.value = value;
        return;
      }
      if (e) node.entries = node.entries.filter((x) => x !== e);
      const entry = { key: key, keyLine: null, value: ymlEmptyScalar(value) };
      node.entries.push(entry);
      this._ymlSortEntries(node);
      if (item.line != null) {
        st.pending.keys = st.pending.keys.filter((x) => !(x.item === item && x.key === key));
        st.pending.keys.push({ item: item, key: key });
      }
    }

    /* 设置一个列表字段（标签这种）：整块换掉，老行删掉、新块发布时插回去 */
    _ymlSetListKey(did, key, values) {
      const st = this._ymlState();
      const item = st.reg && st.reg.items.get(did);
      if (!item || !item.node || item.node.kind !== "map") return;
      const node = item.node;
      const old = ymlEntryOf(node, key);
      if (old) {
        if (old.keyLine != null) {
          st.pending.drops.push({
            line: old.keyLine,
            endLine: old.value && old.value.endLine != null ? old.value.endLine : old.keyLine,
            exact: true,
          });
        }
        node.entries = node.entries.filter((x) => x !== old);
      }
      st.pending.keys = st.pending.keys.filter((x) => !(x.item === item && x.key === key));
      if (!values.length) return;
      const indent = (node.indent != null ? node.indent : 4) + 2;
      node.entries.push({
        key: key,
        keyLine: null,
        value: {
          kind: "seq",
          items: values.map((v) => ({ node: ymlEmptyScalar(v), line: null, endLine: null })),
          line: null, endLine: null, indent: indent,
        },
      });
      this._ymlSortEntries(node);
      if (item.line != null) st.pending.keys.push({ item: item, key: key });
    }

    _ymlSortEntries(node) {
      node.entries.sort((a, b) => {
        const ia = YML_NOTE_FIELDS.findIndex((d) => d.key === a.key);
        const ib = YML_NOTE_FIELDS.findIndex((d) => d.key === b.key);
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      });
    }

    _ymlEdit(did) {
      const st = this._ymlState();
      const item = st.reg && st.reg.items.get(did);
      if (!item) return;
      st.editingItem = item.node;
      this._ymlPaintList();
    }

    _ymlTogglePin(did) {
      const st = this._ymlState();
      const item = st.reg && st.reg.items.get(did);
      if (!item) return;
      const e = ymlEntryOf(item.node, "pinned");
      if (e && e.value && e.value.kind === "scalar") {
        e.value.value = !e.value.value;
      } else {
        this._ymlAddKey(did, "pinned", true);
        return;
      }
      this._ymlPaintList();
      this._ymlFlush();
    }

    /* 给某条补一个可选字段，并直接进编辑态让用户填 */
    _ymlAddKey(did, key, value) {
      const st = this._ymlState();
      const item = st.reg && st.reg.items.get(did);
      if (!item || !item.node || item.node.kind !== "map") return;
      const node = item.node;
      if (ymlEntryOf(node, key)) return;
      const indent = node.indent != null ? node.indent : 4;
      const def = YML_NOTE_FIELDS.find((d) => d.key === key);
      const entry = { key: key, keyLine: null, value: null };
      if (def && def.list) {
        entry.value = { kind: "seq", items: [], line: null, endLine: null, indent: indent + 2 };
      } else if (key === "pinned") {
        entry.value = ymlEmptyScalar(value === undefined ? false : !!value);
      } else if (key === "date") {
        entry.value = ymlEmptyScalar(fmtYmdHms(new Date()).slice(0, 16));
      } else {
        entry.value = ymlEmptyScalar(value === undefined ? "" : String(value));
      }
      node.entries.push(entry);
      /* 按字段表的顺序站好，别让 location 排到 images 后面 */
      node.entries.sort((a, b) => {
        const ia = YML_NOTE_FIELDS.findIndex((d) => d.key === a.key);
        const ib = YML_NOTE_FIELDS.findIndex((d) => d.key === b.key);
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      });
      if (item.line != null) st.pending.keys.push({ item: item, key: key });
      st.editingItem = node;
      st.focusField = key;
      this._ymlPaintList();
      this._ymlFlush();
    }

    /* 列表里加一行（编辑态下 tags / images 的「添加」） */
    _ymlAdd(sid) {
      const st = this._ymlState();
      const seq = st.reg && st.reg.seqs.get(sid);
      if (!seq) return;
      const meta = (st.reg.seqMeta && st.reg.seqMeta.get(sid)) || {};
      const item = { node: ymlEmptyScalar(""), line: null, endLine: null };
      seq.items = seq.items || [];
      seq.items.push(item);
      /* 这个 seq 已经写在盘上的，才需要单独记一行插到哪儿 */
      if (meta.keyLine != null) {
        const disk = seq.items.filter((x) => x.line != null);
        const last = disk[disk.length - 1];
        st.pending.seqItems.push({
          seq: seq,
          item: item,
          at: (last ? last.endLine : meta.keyLine) + 1,
          indent: seq.indent == null ? 6 : seq.indent,
        });
      }
      this._ymlPaintList();
      const rows = this._ymlEl.querySelectorAll('[data-role="yml-scalar"]');
      const lastEl = rows[rows.length - 1];
      if (lastEl && typeof lastEl.focus === "function") lastEl.focus();
    }

    /* 删一条：整条碎碎念，或编辑态里列表中的一行。
       整条删除要确认，而且**确认后立刻写回 yml** —— 删除是破坏性操作，
       不能只躺在内存里等发布；其它改动（正文 / 新增）仍然走发布时才落盘。 */
    async _ymlDel(did) {
      const st = this._ymlState();
      const item = st.reg && st.reg.items.get(did);
      if (!item) return;
      const seq = this._ymlNotesSeq();
      const inNotes = !!(seq && seq.items.indexOf(item) >= 0);

      /* 编辑态里 tags / images 的一行：太碎，不弹确认 */
      if (!inNotes) {
        if (item.line != null) {
          st.pending.drops.push({ line: item.line, endLine: item.endLine == null ? item.line : item.endLine });
        } else {
          st.pending.seqItems = (st.pending.seqItems || []).filter((x) => x.item !== item);
        }
        st.reg.seqs.forEach((s) => {
          const i = (s.items || []).indexOf(item);
          if (i >= 0) s.items.splice(i, 1);
        });
        this._ymlPaintList();
        return;
      }

      const preview = String(ymlScalarOf(item.node, "content") || "").trim().slice(0, 40);
      const label = preview ? `「${escHtml(preview)}${preview.length >= 40 ? "…" : ""}」` : "这条碎碎念";
      const ok = await this._askConfirm(
        `${NAME} · 删除碎碎念`,
        `确定删除 ${label} 吗？<br><br>删掉后<b>会立刻从 lumina.yml 里移除</b>；博客上要等下次「发布到 Hexo」才消失。`,
        "删除"
      );
      if (!ok) return;

      seq.items.splice(seq.items.indexOf(item), 1);
      st.pending.items = (st.pending.items || []).filter((x) => x.itemNode !== item.node);
      st.pending.keys = (st.pending.keys || []).filter((x) => x.item !== item);
      st.pending.seqItems = (st.pending.seqItems || []).filter((x) => x.item !== item);
      if (st.editingItem === item.node) st.editingItem = null;
      /* 已经在盘上的才需要记行区间（新加还没发布的那条，删掉即可） */
      if (item.line != null) {
        st.pending.drops.push({ line: item.line, endLine: item.endLine == null ? item.line : item.endLine });
      }
      this._ymlPaintList();

      /* 立刻落盘：这样「删了但 yml 里还在」的情况不会再出现 */
      const wrote = this._ymlWriteFile();
      showMessage(wrote ? `${NAME}:已删除，yml 已更新` : `${NAME}:已删除，写文件失败，下次发布会补上`, wrote ? undefined : "error");
    }

    _ymlReload() {
      const st = this._ymlState();
      if (!st.file) return;
      const go = () => this._ymlLoad(st.file);
      if (this._ymlDirty()) {
        confirm("重新读取会丢弃还没发布的改动，继续？").then((ok) => { if (ok) go(); }).catch(() => {});
        return;
      }
      go();
    }

    _ymlSwitch(file) {
      const st = this._ymlState();
      if (!file || file === st.file) return;
      if (this._ymlDirty()) {
        confirm("还有没发布的改动，切换文件会丢掉，继续？")
          .then((ok) => { if (ok) this._ymlLoad(file); })
          .catch(() => {});
        return;
      }
      this._ymlLoad(file);
    }

    _ymlImport(file) {
      if (!file) return;
      if (file !== YML_ONLY_FILE) {
        showMessage(`${NAME}:这一版只接管 ${YML_ONLY_FILE}`, "error");
        return;
      }
      const st = this._ymlState();
      const files = this.data.blogYaml.files;
      if (!files.includes(file)) files.push(file);
      this.data.blogYaml.active = file;
      this.saveDataSoon();
      this._ymlLoad(file);
      showMessage(`${NAME}:已导入 ${file}`);
    }

    _ymlUnimport(file) {
      const st = this._ymlState();
      const files = this.data.blogYaml.files;
      const i = files.indexOf(file);
      if (i < 0) return;
      files.splice(i, 1);
      if (this.data.blogYaml.active === file) this.data.blogYaml.active = files[0] || "";
      this.saveDataSoon();
      if (st.file === file) {
        st.file = "";
        st.doc = null;
        st.text = "";
        st.pending = { items: [], keys: [], drops: [], seqItems: [] };
        if (this._ymlEl) {
          this._ymlPaintCompose();
          this._ymlPaintList();
            }
      } else if (this._ymlEl) {
        this._ymlPaintList();
      }
      showMessage(`${NAME}:已从面板移除 ${file}（文件没删）`);
    }

    /* 日志只往发布的那个弹窗里写（页面上不再有日志区） */
    _ymlLog(text, kind) {
      const box = this._ymlLogEl;
      if (!box) return;
      const row = document.createElement("div");
      row.className = "LightgardenYml__logLine" + (kind ? ` LightgardenYml__logLine--${kind}` : "");
      row.textContent = String(text);
      box.appendChild(row);
      while (box.childNodes.length > 400 && box.firstChild) box.removeChild(box.firstChild);
      box.scrollTop = box.scrollHeight;
    }

    /* 发布 = 写回 yml + 跑部署 */
    async _ymlPublish() {
      const st = this._ymlState();
      if (st.publishing) return;
      const root = String(this.data.hexoRoot || "").trim();
      const cmd = String(this.data.hexoDeployCmd || "").trim();
      if (!root) { showMessage(`${NAME}:先去设置里填博客根目录`, "error"); return; }
      if (!cmd) { showMessage(`${NAME}:没配部署命令，改完自己去跑 deploy.bat 就行`, "error"); return; }
      if (!hexoNodeEnv()) { showMessage(`${NAME}:请在思源桌面端使用`, "error"); return; }

      st.publishing = true;
      /* 日志走弹窗：发布是个要等几十秒的动作，把输出塞在输入框上面
         会把整页顶下去，也容易被误点走 */
      const modal = this._openModal({
        title: `${NAME} · 发布到 Hexo`,
        wide: true,
        modalClass: "LightgardenYml__logModal",
        bodyHtml: `<div class="LightgardenYml__logBox">
            <div class="LightgardenYml__logTitle">${lgIcon("iconSend")}部署日志</div>
            <div class="LightgardenYml__log" data-role="yml-log"></div>
          </div>`,
        footHtml: `<span class="LightgardenYml__logState" data-role="yml-log-state">正在发布…</span>
          <button type="button" class="LightgardenBtn LightgardenBtn--small" data-role="modal-close">关闭</button>`,
        stack: true,
        onClose: () => { this._ymlLogEl = null; this._ymlLogStateEl = null; },
      });
      this._ymlLogEl = modal ? modal.mask.querySelector('[data-role="yml-log"]') : null;
      this._ymlLogStateEl = modal ? modal.mask.querySelector('[data-role="yml-log-state"]') : null;

      this._ymlLog(`在 ${root} 执行：${cmd}`);
      let okDone = false;
      try {
        /* 图片在「选图」那一步就已经传好了，这里只做兜底：
           blob: 之类的临时地址一律剔掉，绝不写进数据文件 */
        this._ymlDropBrokenImages((t, k) => this._ymlLog(t, k));
        /* 然后把内存里的改动写进 yml —— 这是整页唯一的落盘时机 */
        if (!this._ymlWriteFile()) {
          st.publishing = false;
          this._ymlLog("没有写进文件，发布中止", "err");
          return;
        }
        this._ymlLog("部署期间别关思源，日志会实时打在这里", "warn");
        const code = await runHexoDeploy(root, cmd, (line) => this._ymlLog(line));
        if (code !== 0) this._ymlLog(`部署命令退出码 ${code}，按上面的输出排查`, "err");
        else {
          okDone = true;
          this._ymlLog("部署完成，稍等一两分钟就能在博客上看到", "ok");
          showMessage(`${NAME}:已发布到博客`);
        }
      } catch (e) {
        this._ymlLog(`发布失败：${errText(e)}`, "err");
        showMessage(`${NAME}:发布失败 —— ${errText(e)}`, "error");
      }
      st.publishing = false;
      if (this._ymlLogStateEl) {
        this._ymlLogStateEl.textContent = okDone ? "发布完成" : "发布未完成";
        this._ymlLogStateEl.className = "LightgardenYml__logState" + (okDone ? " LightgardenYml__logState--ok" : " LightgardenYml__logState--err");
      }
    }

  };
})();
