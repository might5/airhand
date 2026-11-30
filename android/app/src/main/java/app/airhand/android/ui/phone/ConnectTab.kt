package app.airhand.android.ui.phone

import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.ContentPaste
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.DevicesOther
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.airhand.android.AirhandApp
import app.airhand.android.R
import app.airhand.android.controller.RemoteSession
import app.airhand.android.core.Code
import app.airhand.android.core.Problem
import app.airhand.android.core.ServerState
import app.airhand.android.data.SavedDevice
import app.airhand.android.ui.CodeInput
import app.airhand.android.ui.ConfirmDialog
import app.airhand.android.ui.EditTextDialog
import app.airhand.android.ui.Logo
import app.airhand.android.ui.Messages
import app.airhand.android.ui.OsAvatar
import app.airhand.android.ui.SectionTitle
import app.airhand.android.ui.ServerPill
import app.airhand.android.ui.session.SessionActivity
import app.airhand.android.ui.theme.Home
import kotlinx.coroutines.launch

/**
 * "远程"页：输入控制码连接，或者点一下连接过的设备。
 *
 * 连接的过程留在这一页（按钮 / 设备上转圈），连上了才进入远程画面；连不上就在原地说明原因。
 * 连接过的设备不在线时，在设备上显示"等待上线"，对方一上线就自动连上。
 */
@Composable
fun ConnectTab(modifier: Modifier, snackbar: SnackbarHostState, onOpenSettings: () -> Unit) {
    val app = AirhandApp.instance
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    val server by app.controller.server.collectAsState()
    val devices by app.devices.flow.collectAsState()
    val session by app.session.collectAsState()
    val phase = session?.phase?.collectAsState()?.value

    var code by rememberSaveable { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var errorCode by remember { mutableStateOf<String?>(null) }
    var serverDetails by remember { mutableStateOf(false) }
    var renaming by remember { mutableStateOf<SavedDevice?>(null) }
    // 端到端握手要用户决定的失败（要配对码 / 对方的身份变了）：哪个控制码、什么问题
    var askUser by remember { mutableStateOf<Pair<String, Problem>?>(null) }
    var deleting by remember { mutableStateOf<SavedDevice?>(null) }
    val clipHasText = rememberClipHasText()

    // 第一次连接失败：在原地显示原因，会话作废
    LaunchedEffect(session, phase) {
        val s = session ?: return@LaunchedEffect
        if (phase is RemoteSession.Phase.Failed) {
            error = Messages.problem(ctx, phase.reason)
            errorCode = s.code
            if (phase.reason.needsPairing) askUser = s.code to phase.reason
            app.endSession(s)
        }
        // 连上了：这台已经在“我的设备”里，输入框清空
        if (phase is RemoteSession.Phase.Live && Code.parse(code) == s.code) code = ""
    }

    fun connect(c: String) {
        val parsed = Code.parse(c)
        if (parsed == null) {
            error = ctx.getString(R.string.problem_invalid_code)
            errorCode = c
            return
        }
        // 已经在连这台了（连点两下、输入法重复提交）
        val cur = app.session.value
        if (cur != null && cur.code == parsed && cur.phase.value !is RemoteSession.Phase.Failed && cur.phase.value !is RemoteSession.Phase.Closed) return
        error = null
        errorCode = null
        app.startSession(parsed, viewOnly = false)
        focus.clearFocus()
    }

    val busyCode = session?.code.takeIf { phase is RemoteSession.Phase.Connecting }
    val waitingCode = session?.code.takeIf { phase is RemoteSession.Phase.WaitingHost }

    // 首页底色跟桌面端控制台一致：深蓝灰底 + 顶部一道极淡的中性白光
    LazyColumn(
        modifier
            .fillMaxSize()
            .background(Home.bg)
            .drawBehind {
                drawRect(
                    brush = Brush.verticalGradient(
                        colors = listOf(Color(0x0BFFFFFF), Color(0x00FFFFFF)),
                        startY = 0f,
                        endY = 420.dp.toPx(),
                    ),
                )
            },
        contentPadding = PaddingValues(bottom = 24.dp),
    ) {
        item {
            Row(
                Modifier
                    .fillMaxWidth()
                    .padding(start = 16.dp, end = 16.dp, top = 18.dp, bottom = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Logo(32.dp)
                Spacer(Modifier.width(10.dp))
                Text(
                    stringResource(R.string.app_name),
                    fontSize = 21.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = Home.text,
                    modifier = Modifier.weight(1f),
                )
                ServerPill(server, onClick = { serverDetails = true }, homeStyle = true)
            }
        }

        // 连接卡片：跟桌面端 .nt-card + .hero-icon + .code-box + .primary-btn 一致
        item {
            HomeCard(
                Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
                padding = 20.dp,
            ) {
                Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                    Box(
                        Modifier
                            .size(56.dp)
                            .clip(RoundedCornerShape(17.dp))
                            .background(Home.heroBrush)
                            .border(1.dp, Home.edge2, RoundedCornerShape(17.dp)),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            Icons.Outlined.DevicesOther,
                            null,
                            tint = Home.text2,
                            modifier = Modifier.size(26.dp),
                        )
                    }
                    Spacer(Modifier.height(14.dp))
                    Text(
                        stringResource(R.string.connect_title),
                        fontSize = 21.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = Home.text,
                        textAlign = TextAlign.Center,
                    )
                    Spacer(Modifier.height(8.dp))
                    Text(
                        stringResource(R.string.connect_hint),
                        fontSize = 13.sp,
                        lineHeight = 21.sp,
                        color = Home.text2,
                        textAlign = TextAlign.Center,
                    )
                }
                Spacer(Modifier.height(18.dp))
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        stringResource(R.string.connect_code_label),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        color = Home.text3,
                    )
                    Spacer(Modifier.weight(1f))
                    if (clipHasText && busyCode == null) {
                        HomeTextButton(stringResource(R.string.connect_paste), Icons.Outlined.ContentPaste) {
                            val found = Code.find(app.clipboard.read())
                            if (found != null) {
                                code = found
                                connect(found)
                            } else {
                                scope.launch { snackbar.showSnackbar(ctx.getString(R.string.connect_no_code_in_clipboard)) }
                            }
                        }
                    }
                }
                Spacer(Modifier.height(8.dp))
                CodeInput(
                    value = code,
                    onValueChange = {
                        code = it
                        if (errorCode != null) {
                            error = null
                            errorCode = null
                        }
                    },
                    onComplete = { connect(it) },
                    enabled = busyCode == null,
                    isError = error != null && errorCode == code,
                    modifier = Modifier.fillMaxWidth(),
                    homeStyle = true,
                )
                AnimatedVisibility(error != null && (errorCode == null || errorCode == code || code.isEmpty())) {
                    HomeErrorBox(error ?: "")
                }
                Spacer(Modifier.height(18.dp))
                HomePrimaryButton(
                    text = if (busyCode != null && busyCode == Code.parse(code)) {
                        stringResource(R.string.connecting)
                    } else {
                        stringResource(R.string.connect)
                    },
                    enabled = code.length == 6 && busyCode == null,
                    loading = busyCode != null && busyCode == Code.parse(code),
                    onClick = { connect(code) },
                )
            }
        }

        // 会话还在（例如按了主页键离开了远程画面）：一键回去
        val s = session
        if (s != null && (phase is RemoteSession.Phase.Live || phase is RemoteSession.Phase.Reconnecting)) {
            item {
                ActiveSessionCard(
                    name = s.hostName.collectAsState().value.ifBlank { Code.format(s.code) },
                    os = s.hostOs.collectAsState().value,
                    onOpen = { ctx.startActivity(Intent(ctx, SessionActivity::class.java)) },
                    onDisconnect = { app.endSession(s) },
                )
            }
        }

        if (server is ServerState.Disconnected) {
            item {
                ServerProblemCard((server as ServerState.Disconnected).let { Messages.problem(ctx, it.reason) }, onOpenSettings)
            }
        }

        item { SectionTitle(stringResource(R.string.my_devices), count = devices.size, homeStyle = true) }
        if (devices.isEmpty()) {
            item { EmptyDevices() }
        }
        items(devices, key = { it.code }) { d ->
            DeviceRow(
                d,
                connecting = busyCode == d.code,
                waiting = waitingCode == d.code,
                error = if (errorCode == d.code && code != d.code) error else null,
                onClick = {
                    if (waitingCode == d.code || busyCode == d.code) return@DeviceRow
                    connect(d.code)
                },
                onCancel = { app.endSession() },
                onRename = { renaming = d },
                onCopy = {
                    app.clipboard.write(Code.format(d.code))
                    scope.launch { snackbar.showSnackbar(ctx.getString(R.string.copied)) }
                },
                onDelete = { deleting = d },
            )
        }
    }

    // 对方要配对码、或者对方的身份变了（用户确认是重装了之后重新配对）：输入对方托盘菜单里的配对码再连
    askUser?.let { (c, p) ->
        val hint = stringResource(R.string.pairing_hint)
        EditTextDialog(
            title = stringResource(R.string.pairing_title),
            initial = "",
            label = stringResource(R.string.pairing_label),
            supporting = Messages.problem(ctx, p),
            placeholder = "000000",
            keyboardType = KeyboardType.Number,
            validate = { if (it.count(Char::isDigit) == 6) null else hint },
            onDismiss = { askUser = null },
            onSave = {
                askUser = null
                error = null
                errorCode = null
                app.startSession(c, viewOnly = false, pairing = it.filter(Char::isDigit))
            },
        )
    }
    renaming?.let { d ->
        EditTextDialog(
            title = stringResource(R.string.device_rename),
            initial = d.title(),
            placeholder = d.hostName.ifBlank { Code.format(d.code) },
            onDismiss = { renaming = null },
            onSave = {
                app.devices.rename(d.code, it.takeIf { n -> n != d.hostName })
                renaming = null
            },
        )
    }
    deleting?.let { d ->
        ConfirmDialog(
            title = stringResource(R.string.device_delete_title),
            text = stringResource(R.string.device_delete_text, d.title().ifBlank { Code.format(d.code) }),
            confirm = stringResource(R.string.delete),
            destructive = true,
            onDismiss = { deleting = null },
            onConfirm = {
                deleting = null
                val removed = d
                app.devices.delete(d.code)
                scope.launch {
                    val r = snackbar.showSnackbar(ctx.getString(R.string.device_deleted), ctx.getString(R.string.undo), withDismissAction = true)
                    if (r == SnackbarResult.ActionPerformed) app.devices.restore(removed)
                }
            },
        )
    }
    if (serverDetails) {
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { serverDetails = false },
            title = { Text(stringResource(R.string.server)) },
            text = {
                Column {
                    Text(app.settings.value.server, style = MaterialTheme.typography.bodyLarge)
                    Spacer(Modifier.height(8.dp))
                    Text(Messages.server(ctx, server), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            },
            confirmButton = { TextButton(onClick = { serverDetails = false }) { Text(stringResource(R.string.close)) } },
            dismissButton = {
                TextButton(onClick = {
                    serverDetails = false
                    onOpenSettings()
                }) { Text(stringResource(R.string.open_settings)) }
            },
        )
    }
}

/** 首页的实色卡片：桌面端 .nt-card —— 实色底 + 1px 细描边（不再是材质抬升 / 半透明容器） */
@Composable
private fun HomeCard(
    modifier: Modifier = Modifier,
    padding: Dp = 18.dp,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(Home.card)
            .border(1.dp, Home.edge.copy(alpha = 0.06f), RoundedCornerShape(16.dp))
            .padding(padding),
        content = content,
    )
}

/** 首页主按钮：桌面端 .primary-btn —— 中性白金属底 + 深色字，禁用时退回浅玻璃 + 弱文字 */
@Composable
private fun HomePrimaryButton(
    text: String,
    enabled: Boolean,
    loading: Boolean = false,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(13.dp)
    val active = enabled && !loading
    Box(
        Modifier
            .fillMaxWidth()
            .height(52.dp)
            .clip(shape)
            .background(if (active) Home.brandBrush else Brush.verticalGradient(listOf(Home.soft, Home.soft)))
            .clickable(enabled = enabled && !loading, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (loading) {
                CircularProgressIndicator(
                    Modifier.size(18.dp),
                    strokeWidth = 2.dp,
                    color = if (active) Home.brandText else Home.text3,
                )
                Spacer(Modifier.width(10.dp))
            }
            Text(
                text,
                fontSize = 15.sp,
                fontWeight = FontWeight.SemiBold,
                color = if (active) Home.brandText else Home.text3,
            )
        }
    }
}

/** 首页的文字按钮：中性灰小字，淡色按下反馈，不带底色块 */
@Composable
private fun HomeTextButton(text: String, leading: ImageVector? = null, onClick: () -> Unit) {
    Row(
        Modifier
            .clip(RoundedCornerShape(8.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (leading != null) {
            Icon(leading, null, tint = Home.text2, modifier = Modifier.size(15.dp))
            Spacer(Modifier.width(6.dp))
        }
        Text(text, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = Home.text2)
    }
}

/** 首页错误条：桌面端 .error-box —— 淡红底 + 细描边 + 浅红文字 */
@Composable
private fun HomeErrorBox(text: String) {
    Box(
        Modifier
            .fillMaxWidth()
            .padding(top = 12.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(Home.bad.copy(alpha = 0.09f))
            .border(1.dp, Home.bad.copy(alpha = 0.26f), RoundedCornerShape(12.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp),
    ) {
        Text(text, fontSize = 13.sp, lineHeight = 20.sp, color = Home.errorText)
    }
}

@Composable
private fun ActiveSessionCard(name: String, os: String, onOpen: () -> Unit, onDisconnect: () -> Unit) {
    Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp)) {
        Row(
            Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(14.dp))
                .background(Home.itemBrush)
                .border(1.dp, Home.good.copy(alpha = 0.30f), RoundedCornerShape(14.dp))
                .clickable(onClick = onOpen)
                .heightIn(min = 58.dp)
                .padding(start = 10.dp, end = 6.dp, top = 9.dp, bottom = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OsAvatar(os, 36.dp, homeStyle = true)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    name,
                    fontSize = 13.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = Home.text,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(2.dp))
                Text(stringResource(R.string.session_active), fontSize = 11.5.sp, color = Home.good)
            }
            HomeTextButton(stringResource(R.string.disconnect)) { onDisconnect() }
        }
    }
}

@Composable
private fun ServerProblemCard(text: String, onOpenSettings: () -> Unit) {
    Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp)) {
        Row(
            Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(Home.bad.copy(alpha = 0.09f))
                .border(1.dp, Home.bad.copy(alpha = 0.26f), RoundedCornerShape(12.dp))
                .padding(start = 14.dp, end = 6.dp, top = 10.dp, bottom = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text,
                fontSize = 13.sp,
                lineHeight = 20.sp,
                color = Home.errorText,
                modifier = Modifier.weight(1f),
            )
            HomeTextButton(stringResource(R.string.open_settings)) { onOpenSettings() }
        }
    }
}

@Composable
private fun EmptyDevices() {
    // 空列表给一块实色卡片，跟 iOS 那边一样，别让「我的设备」下面直接空着
    HomeCard(Modifier.padding(horizontal = 16.dp, vertical = 3.dp), padding = 16.dp) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(
                Icons.Outlined.DevicesOther,
                null,
                tint = Home.text3,
                modifier = Modifier.size(20.dp),
            )
            Spacer(Modifier.width(12.dp))
            Text(
                stringResource(R.string.my_devices_empty),
                fontSize = 13.sp,
                lineHeight = 20.sp,
                color = Home.text2,
                modifier = Modifier.weight(1f),
            )
        }
    }
}

@Composable
private fun DeviceRow(
    d: SavedDevice,
    connecting: Boolean,
    waiting: Boolean,
    error: String?,
    onClick: () -> Unit,
    onCancel: () -> Unit,
    onRename: () -> Unit,
    onCopy: () -> Unit,
    onDelete: () -> Unit,
) {
    val ctx = LocalContext.current
    var menu by remember { mutableStateOf(false) }
    // 设备行：桌面端 .device-item —— 浅玻璃渐变底 + 1px 细描边，连接中描边转绿，出错时压暗
    val shape = RoundedCornerShape(14.dp)
    val rowModifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 16.dp, vertical = 3.dp)
        .clip(shape)
        .background(Home.itemBrush)
        .border(
            1.dp,
            when {
                error != null -> Home.bad.copy(alpha = 0.40f)
                waiting -> Home.good.copy(alpha = 0.30f)
                else -> Home.edge
            },
            shape,
        )
        .clickable(enabled = !connecting, onClick = onClick)
        .heightIn(min = 58.dp)
        .padding(start = 10.dp, end = 4.dp, top = 9.dp, bottom = 9.dp)
    Row(rowModifier, verticalAlignment = Alignment.CenterVertically) {
        OsAvatar(d.hostOs, 36.dp, homeStyle = true)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(
                d.title().ifBlank { Code.format(d.code) },
                fontSize = 13.5.sp,
                fontWeight = FontWeight.SemiBold,
                color = Home.text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(2.dp))
            val sub = listOf(Code.format(d.code), d.hostOs, Messages.ago(ctx, d.lastUsed)).filter { it.isNotBlank() }.joinToString(" · ")
            Text(
                sub,
                fontSize = 11.5.sp,
                color = Home.text3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            when {
                waiting -> Text(stringResource(R.string.device_waiting), fontSize = 11.5.sp, color = Home.good)
                error != null -> Text(error, fontSize = 11.5.sp, color = Home.bad)
            }
        }
        when {
            connecting -> Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = Home.text2)
            }
            waiting -> HomeTextButton(stringResource(R.string.cancel)) { onCancel() }
            else -> Box {
                IconButton(onClick = { menu = true }) {
                    Icon(Icons.Outlined.MoreVert, stringResource(R.string.more), tint = Home.text3)
                }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.device_rename)) },
                        leadingIcon = { Icon(Icons.Outlined.Edit, null) },
                        onClick = { menu = false; onRename() },
                    )
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.copy_code)) },
                        leadingIcon = { Icon(Icons.Outlined.ContentCopy, null) },
                        onClick = { menu = false; onCopy() },
                    )
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.delete)) },
                        leadingIcon = { Icon(Icons.Outlined.DeleteOutline, null) },
                        onClick = { menu = false; onDelete() },
                    )
                }
            }
        }
    }
}

/** 剪贴板里有没有文本（只看描述，不读内容：Android 12+ 读剪贴板会弹出提示） */
@Composable
private fun rememberClipHasText(): Boolean {
    val ctx = LocalContext.current
    val owner = LocalLifecycleOwner.current
    var has by remember { mutableStateOf(false) }
    DisposableEffect(owner) {
        val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        fun check() {
            has = runCatching {
                cm.hasPrimaryClip() && cm.primaryClipDescription?.let {
                    it.hasMimeType(ClipDescription.MIMETYPE_TEXT_PLAIN) || it.hasMimeType(ClipDescription.MIMETYPE_TEXT_HTML)
                } == true
            }.getOrDefault(false)
        }
        val listener = ClipboardManager.OnPrimaryClipChangedListener { check() }
        val obs = LifecycleEventObserver { _, e -> if (e == Lifecycle.Event.ON_RESUME) check() }
        owner.lifecycle.addObserver(obs)
        cm.addPrimaryClipChangedListener(listener)
        check()
        onDispose {
            owner.lifecycle.removeObserver(obs)
            cm.removePrimaryClipChangedListener(listener)
        }
    }
    return has
}
