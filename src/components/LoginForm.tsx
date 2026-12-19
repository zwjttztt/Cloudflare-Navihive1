import React, { useEffect, useRef, useState } from "react";
import {
    TextField,
    Button,
    Typography,
    Box,
    CircularProgress,
    Alert,
    Paper,
    FormControlLabel,
    Checkbox,
    Stack,
    Chip,
    Divider,
    InputAdornment,
} from "@mui/material";
import UploadFileIcon from "@mui/icons-material/UploadFile";
import PersonOutlineIcon from "@mui/icons-material/PersonOutlined";
import PersonAddAltIcon from "@mui/icons-material/PersonAddAlt";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import { readRememberedLogin } from "../utils/rememberedLogin";
import { BRAND } from "../brand";
import { BrandMark } from "./BrandMark";
import { PasswordField } from "./PasswordField";
import {
    algLabel,
    checkWebCryptoSupport,
    parseRecoveryKeyFile,
    signRecoveryToken,
    type RecoveryAlg,
} from "../utils/recoveryKey";

interface LoginFormProps {
    /** 站点名：改过「网站设置 → 基本信息 → 网站名称」就用改过的，没改过回落到品牌名 */
    brandName?: string;
    /** 品牌区图标下面那句话；默认取 BRAND.description（改站点标题不带动它，
     *  因为描述存在服务端配置里、要登录后才能取 —— 与 brandName 同思路兜底） */
    brandTagline?: string;
    /** 提交登录；remember 为是否勾选「记住我」（只延长会话 Cookie，不存密码） */
    onLogin: (username: string, password: string, remember: boolean) => void;
    loading?: boolean;
    error?: string | null;
    /** 提交恢复令牌（由私钥本地签名得到），返回结果由父组件弹提示 */
    onRecover?: (token: string) => Promise<{ success: boolean; message?: string }>;
    recoverConfigured?: boolean;
    /** 用邀请码注册新账号；不传则不显示注册入口 */
    onRegister?: (
        username: string,
        password: string,
        inviteCode: string
    ) => Promise<{ success: boolean; message?: string }>;
}

/** 已载入的私钥：只留在内存里，既不上传也不进 localStorage */
interface LoadedKey {
    alg: RecoveryAlg;
    privateKey: string;
    fileName: string;
}

/**
 * 登录页顶上居中的品牌名。
 * 站点标题存在服务端配置里，而配置接口要登录后才能取，所以这里用部署时的品牌名兜底
 * （index.html / manifest 里也是同一个名字）。
 */

const LoginForm: React.FC<LoginFormProps> = ({
    brandName = BRAND.name,
    brandTagline = BRAND.description,
    onLogin,
    loading = false,
    error = null,
    onRecover,
    recoverConfigured = false,
    onRegister,
}) => {
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    // 自托管默认勾选「记住账号名」=> 会话 TTL 走 30 天（REMEMBER_TOKEN_TTL），
    // 关机等过夜后再开仍在保留期内，进首页直接是已登录态而非登录页。
    const [remember, setRemember] = useState(true);

    // 登录 / 注册 / 恢复账号 三个视图
    const [mode, setMode] = useState<"login" | "register" | "recover">("login");
    const [loadedKey, setLoadedKey] = useState<LoadedKey | null>(null);
    const [newUsername, setNewUsername] = useState("");
    const [newPassword, setNewPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [recoverLoading, setRecoverLoading] = useState(false);
    const [localRecoverError, setLocalRecoverError] = useState<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    // 注册表单：账号 + 密码 + 邀请码（邀请码由已登录用户在设置里生成，30 分钟有效）
    const [regUsername, setRegUsername] = useState("");
    const [regPassword, setRegPassword] = useState("");
    const [regConfirm, setRegConfirm] = useState("");
    const [regInvite, setRegInvite] = useState("");
    const [regLoading, setRegLoading] = useState(false);
    const [regError, setRegError] = useState<string | null>(null);
    const [regNotice, setRegNotice] = useState<string | null>(null);

    // 打开登录页时只回填上次记住的账号名：
    // 密码不再存本地，持续登录由服务端 HttpOnly Cookie 负责。
    useEffect(() => {
        const saved = readRememberedLogin();
        if (saved) {
            setUsername(saved.username);
            setRemember(true);
        }
    }, []);

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        onLogin(username, password, remember);
    };

    // 选择私钥文件：只在本机读取并解析，文件内容不会发往服务器
    const handlePickKeyFile = async (file: File | undefined) => {
        if (!file) return;
        setLocalRecoverError(null);
        try {
            const text = await file.text();
            const parsed = parseRecoveryKeyFile(text);
            setLoadedKey({
                alg: parsed.alg,
                privateKey: parsed.privateKey,
                fileName: file.name,
            });
        } catch (err) {
            setLoadedKey(null);
            setLocalRecoverError(
                "私钥文件读不出来：" + (err instanceof Error ? err.message : "格式不正确")
            );
        }
    };

    // 上传私钥 → 本地签名 → 提交令牌
    const handleKeyFileSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!loadedKey) {
            setLocalRecoverError("请先选择私钥文件");
            return;
        }
        if (newPassword !== confirmPassword) {
            setLocalRecoverError("两次输入的新密码不一致");
            return;
        }
        if (!newPassword) {
            setLocalRecoverError("请输入新密码");
            return;
        }
        // 这里不做 12 位强度校验：能用私钥签出合法令牌，本身就已证明持有者身份，
        // 再卡长度只会让人在找回密码时被自己挡在门外。服务端收到的也已经是哈希值。

        setLocalRecoverError(null);
        const notSupported = checkWebCryptoSupport();
        if (notSupported) {
            setLocalRecoverError(notSupported);
            return;
        }

        setRecoverLoading(true);
        try {
            // 新密码在本地算成 PBKDF2 哈希后才进令牌，明文不出浏览器
            const signed = await signRecoveryToken({
                alg: loadedKey.alg,
                privateKey: loadedKey.privateKey,
                username: newUsername.trim(),
                password: newPassword,
                expHours: 1,
            });
            const result = await onRecover?.(signed);
            if (result?.success) {
                resetRecoverForm();
                setMode("login");
            } else {
                setLocalRecoverError(result?.message || "恢复失败，请重试");
            }
        } catch (err) {
            setLocalRecoverError(
                "本地签名失败：" +
                    (err instanceof Error ? err.message : "浏览器可能不支持该算法")
            );
        } finally {
            setRecoverLoading(false);
        }
    };

    const resetRecoverForm = () => {
        setLoadedKey(null);
        setNewUsername("");
        setNewPassword("");
        setConfirmPassword("");
        if (fileInputRef.current) fileInputRef.current.value = "";
    };

    /**
     * 切到「忘记密码」视图：账号名不预填。
     * 找回靠的是私钥本身（服务端拿全站公钥挨个验，验中哪个账号就重置哪个），
     * 预填反而会让人以为「必须跟这里填的账号一致」，忘了账号名的人更会被卡住。
     */
    const switchToRecover = () => {
        setMode("recover");
        setLocalRecoverError(null);
    };

    const switchToLogin = () => {
        setMode("login");
        setLocalRecoverError(null);
        setRegError(null);
    };

    const switchToRegister = () => {
        setMode("register");
        setRegError(null);
        setRegNotice(null);
    };

    // 注册：邀请码在服务端校验（是否过期 / 是否用过），前端只做基本完整性检查
    const handleRegisterSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setRegError(null);
        setRegNotice(null);

        const username = regUsername.trim();
        if (username.length < 2) {
            setRegError("账号名至少 2 个字符");
            return;
        }
        if (!regPassword) {
            setRegError("请设置密码");
            return;
        }
        if (regPassword !== regConfirm) {
            setRegError("两次输入的密码不一致");
            return;
        }
        if (!regInvite.trim()) {
            setRegError("请填写邀请码");
            return;
        }

        setRegLoading(true);
        try {
            const result = await onRegister?.(username, regPassword, regInvite.trim());
            if (result?.success) {
                // 注册成功后父组件会直接进入应用，这里把表单清空即可
                setRegUsername("");
                setRegPassword("");
                setRegConfirm("");
                setRegInvite("");
                setMode("login");
            } else {
                setRegError(result?.message || "注册失败，请重试");
            }
        } catch (err) {
            setRegError("注册请求失败：" + (err instanceof Error ? err.message : "未知错误"));
        } finally {
            setRegLoading(false);
        }
    };

    return (
        <Box
            sx={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                width: "100%",
                maxWidth: "100%",
                p: { xs: 2, sm: 3 },
            }}
        >
            {/* 品牌区：图标 + 名字 + 一句话介绍一律居中，三个视图共用。
                A8（2026-10-22）：那句话是「第一屏的产品感」的一半 ——
                只放一个图标和名字，访客知道这是什么站点但不知道它是干嘛的；
                一句话说清楚「个人导航站」这个定位，登录框就不再是凭空出现。 */}
            <Stack
                spacing={0.75}
                sx={{
                    alignItems: 'center',
                    mb: 2.5,
                    textAlign: "center"
                }}>
                <BrandMark size={56} />
                <Typography
                    component='h1'
                    variant='h5'
                    sx={{
                        fontWeight: '800',
                        letterSpacing: 0.5
                    }}>
                    {brandName}
                </Typography>
                <Typography
                    variant='body2'
                    color='text.secondary'
                    data-brand-tagline='1'
                    sx={{ maxWidth: 320, fontSize: 13 }}
                >
                    {brandTagline}
                </Typography>
            </Stack>

            <Paper
                elevation={3}
                sx={{
                    p: { xs: 2.5, sm: 3 },
                    borderRadius: 2,
                    width: "100%",
                    maxWidth: { xs: "90%", sm: 380 },
                }}
            >
                {mode === "login" && error && (
                    <Alert severity='error' sx={{ mb: 3 }}>
                        {error}
                    </Alert>
                )}

                {mode === "recover" && (
                    <Alert severity='info' sx={{ mb: 2 }}>
                        选择你在「设置 → 账号与安全」里下载的恢复私钥文件即可重置密码。
                        文件只在这台设备的浏览器里读取并签名，不会上传到服务器。
                        {!recoverConfigured && " 当前站点尚未配置恢复公钥，找回多半会失败。"}
                    </Alert>
                )}

                {mode === "register" && (
                    <Alert severity='info' sx={{ mb: 2 }}>
                        注册需要一枚邀请码。只有站点所有者能在「设置 → 账号与安全」里生成
                        （普通账号看不到这个入口），邀请码 30 分钟内有效、只能用一次。
                    </Alert>
                )}

                {mode === "register" && (
                    <Box component='form' onSubmit={e => { void handleRegisterSubmit(e); }}>
                        {regError && (
                            <Alert severity='error' sx={{ mb: 2 }}>
                                {regError}
                            </Alert>
                        )}
                        {regNotice && (
                            <Alert severity='info' sx={{ mb: 2 }}>
                                {regNotice}
                            </Alert>
                        )}

                        <Stack spacing={1.5}>
                            <TextField
                                fullWidth
                                required
                                size='small'
                                label='账号名'
                                autoComplete='off'
                                value={regUsername}
                                onChange={e => setRegUsername(e.target.value)}
                                disabled={regLoading}
                                placeholder='2 - 32 个字符'
                                slotProps={{
                                    input: {
                                        startAdornment: (
                                            <InputAdornment position='start'>
                                                <PersonOutlineIcon
                                                    fontSize='small'
                                                    sx={{ color: "text.disabled" }}
                                                />
                                            </InputAdornment>
                                        ),
                                    }
                                }}
                            />
                            <PasswordField
                                id='register-password'
                                label='密码'
                                value={regPassword}
                                onChange={e => setRegPassword(e.target.value)}
                                disabled={regLoading}
                                placeholder='至少 12 位'
                            />
                            <PasswordField
                                id='register-password-confirm'
                                label='确认密码'
                                value={regConfirm}
                                onChange={e => setRegConfirm(e.target.value)}
                                disabled={regLoading}
                            />
                            <TextField
                                fullWidth
                                required
                                size='small'
                                label='邀请码'
                                value={regInvite}
                                onChange={e => setRegInvite(e.target.value.toUpperCase())}
                                disabled={regLoading}
                                placeholder='例如 A2BC3DEF'
                                helperText='大小写均可，提交时会自动转成大写'
                            />
                        </Stack>

                        <Button
                            type='submit'
                            fullWidth
                            variant='contained'
                            color='primary'
                            disabled={
                                regLoading ||
                                !regUsername.trim() ||
                                !regPassword ||
                                !regConfirm ||
                                !regInvite.trim()
                            }
                            size='large'
                            sx={{ py: 1.25, borderRadius: 2, mt: 2 }}
                        >
                            {regLoading ? <CircularProgress size={24} color='inherit' /> : "注册并登录"}
                        </Button>

                        <Box sx={{ mt: 2, textAlign: "center" }}>
                            <Button
                                variant='text'
                                size='small'
                                startIcon={<ArrowBackIcon fontSize='small' />}
                                onClick={switchToLogin}
                                disabled={regLoading}
                                sx={{
                                    color: "text.secondary",
                                    "&:hover": { color: "primary.main" },
                                }}
                            >
                                返回登录
                            </Button>
                        </Box>
                    </Box>
                )}

                {mode === "recover" && (
                    <Box component='form' onSubmit={e => { void handleKeyFileSubmit(e); }}>
                        {localRecoverError && (
                            <Alert severity='error' sx={{ mb: 2 }}>
                                {localRecoverError}
                            </Alert>
                        )}

                        <Stack spacing={1.5}>
                            <Box>
                                <input
                                    ref={fileInputRef}
                                    type='file'
                                    accept='.json,application/json'
                                    style={{ display: "none" }}
                                    onChange={e => void handlePickKeyFile(e.target.files?.[0])}
                                />
                                <Button
                                    fullWidth
                                    variant='outlined'
                                    startIcon={<UploadFileIcon />}
                                    onClick={() => fileInputRef.current?.click()}
                                    disabled={recoverLoading}
                                >
                                    {loadedKey ? "重新选择私钥文件" : "选择私钥文件"}
                                </Button>
                                {loadedKey ? (
                                    <Chip
                                        sx={{ mt: 1, maxWidth: "100%" }}
                                        size='small'
                                        color='success'
                                        label={`已载入：${loadedKey.fileName}（${algLabel(loadedKey.alg)}）`}
                                    />
                                ) : (
                                    <Typography
                                        variant='caption'
                                        sx={{
                                            color: 'text.secondary',
                                            display: "block",
                                            mt: 0.5
                                        }}>
                                        文件名形如 navihive-recovery-key-日期.json
                                    </Typography>
                                )}
                            </Box>

                            <TextField
                                fullWidth
                                size='small'
                                label='账号名（可留空）'
                                value={newUsername}
                                onChange={e => setNewUsername(e.target.value)}
                                disabled={recoverLoading}
                                placeholder='忘了就留空；填新名字会一并改账号名'
                                helperText='找回只认私钥：留空则只重置密码；填了新名字就同时把账号名改成它。'
                            />
                            <PasswordField
                                id='recover-new-password'
                                label='新密码'
                                value={newPassword}
                                onChange={e => setNewPassword(e.target.value)}
                                disabled={recoverLoading}
                            />
                            <PasswordField
                                id='recover-confirm-password'
                                label='确认新密码'
                                value={confirmPassword}
                                onChange={e => setConfirmPassword(e.target.value)}
                                disabled={recoverLoading}
                            />
                        </Stack>

                        <Button
                            type='submit'
                            fullWidth
                            variant='contained'
                            color='primary'
                            disabled={
                                recoverLoading || !loadedKey || !newPassword || !confirmPassword
                            }
                            size='large'
                            sx={{ py: 1.25, borderRadius: 2, mt: 2 }}
                        >
                            {recoverLoading ? <CircularProgress size={24} color='inherit' /> : "重置密码"}
                        </Button>

                        <Box sx={{ mt: 2, textAlign: "center" }}>
                            <Button
                                variant='text'
                                size='small'
                                startIcon={<ArrowBackIcon fontSize='small' />}
                                onClick={switchToLogin}
                                disabled={recoverLoading}
                                sx={{
                                    color: "text.secondary",
                                    "&:hover": { color: "primary.main" },
                                }}
                            >
                                返回登录
                            </Button>
                        </Box>
                    </Box>
                )}

                {mode === "login" && (
                    <Box component='form' onSubmit={handleSubmit}>
                        <Stack spacing={1.5}>
                            <TextField
                                required
                                fullWidth
                                size='small'
                                margin='dense'
                                id='username'
                                label='账号'
                                name='username'
                                autoComplete='username'
                                autoFocus
                                value={username}
                                onChange={e => setUsername(e.target.value)}
                                disabled={loading}
                                slotProps={{
                                    input: {
                                        startAdornment: (
                                            <InputAdornment position='start'>
                                                <PersonOutlineIcon
                                                    fontSize='small'
                                                    sx={{ color: "text.disabled" }}
                                                />
                                            </InputAdornment>
                                        ),
                                    }
                                }}
                            />
                            <PasswordField
                                id='password'
                                label='密码'
                                // 登录页就是要让浏览器填已保存的密码，这里必须是 current-password
                                autoComplete='current-password'
                                value={password}
                                onChange={e => setPassword(e.target.value)}
                                disabled={loading}
                            />
                        </Stack>

                        <Box
                            sx={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                flexWrap: "wrap",
                                gap: 1,
                                mt: 1,
                                mb: 2,
                            }}
                        >
                            <FormControlLabel
                                control={
                                    <Checkbox
                                        checked={remember}
                                        onChange={e => setRemember(e.target.checked)}
                                        disabled={loading}
                                        size='small'
                                        slotProps={{ input: { "aria-label": "记住我" } }}
                                    />
                                }
                                // 说清记住的是什么：只回填账号名 + 延长会话，
                                // 密码一个字节都不落盘（曾经这里会被读成「记住密码」）
                                label='记住账号名（不保存密码，登录状态保留一个月）'
                                sx={{
                                    mr: 0,
                                    "& .MuiFormControlLabel-label": { fontSize: "0.8125rem" },
                                }}
                            />
                            {/* 一直显示：能不能真的找回取决于手里有没有私钥，
                                不该由站点「有没有人配过」来决定按不按钮看得见 */}
                            <Button
                                variant='text'
                                size='small'
                                onClick={switchToRecover}
                                disabled={loading}
                                sx={{
                                    minWidth: 0,
                                    px: 1,
                                    py: 0.25,
                                    borderRadius: 1.5,
                                    color: "text.secondary",
                                    fontSize: "0.8125rem",
                                    textTransform: "none",
                                    "&:hover": {
                                        color: "primary.main",
                                        bgcolor: "action.hover",
                                    },
                                }}
                            >
                                忘记密码
                            </Button>
                        </Box>

                        <Button
                            type='submit'
                            fullWidth
                            variant='contained'
                            color='primary'
                            disabled={loading || !username || !password}
                            size='large'
                            sx={{
                                py: 1.25,
                                borderRadius: 2,
                            }}
                        >
                            {loading ? <CircularProgress size={24} color='inherit' /> : "登录"}
                        </Button>

                        {onRegister && (
                            <>
                                <Divider
                                    sx={{ my: 2, typography: "caption", color: "text.disabled" }}
                                >
                                    还没有账号
                                </Divider>
                                <Button
                                    fullWidth
                                    variant='outlined'
                                    startIcon={<PersonAddAltIcon fontSize='small' />}
                                    onClick={switchToRegister}
                                    disabled={loading}
                                    sx={{
                                        py: 1,
                                        borderRadius: 2,
                                        color: "text.secondary",
                                        borderColor: "divider",
                                        "&:hover": {
                                            color: "primary.main",
                                            borderColor: "primary.main",
                                            bgcolor: "action.hover",
                                        },
                                    }}
                                >
                                    注册
                                </Button>
                            </>
                        )}
                    </Box>
                )}
            </Paper>
        </Box>
    );
};

export default LoginForm;
