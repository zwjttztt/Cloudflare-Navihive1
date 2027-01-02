// 网站设置主窗的「登录凭据」区块（阶段 1 从 SiteSettingsModal.tsx 纯提取）：
// 账号 / 密码、显示切换与一键复制，字段名与 anti-autofill 属性原样保留。
import { IconButton, InputAdornment, Stack, TextField, Tooltip } from "@mui/material";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import VisibilityIcon from "@mui/icons-material/VisibilityOutlined";
import VisibilityOffIcon from "@mui/icons-material/VisibilityOffOutlined";
import { Section } from "../dialogSection";
import { secretInputSx, secretInputType, SECRET_IGNORE_ATTRS } from "../../utils/secretInput";

export type CopiedField = "" | "username" | "password";

export interface CredentialsSectionProps {
    username: string;
    password: string;
    showPassword: boolean;
    copiedField: CopiedField;
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
    onTogglePassword: () => void;
    onCopy: (field: "username" | "password") => void;
}

export default function CredentialsSection({
    username,
    password,
    showPassword,
    copiedField,
    onChange,
    onTogglePassword,
    onCopy,
}: CredentialsSectionProps) {
    const copyButton = (field: "username" | "password", label: string) => (
        <Tooltip title={copiedField === field ? "已复制" : label} open={copiedField === field || undefined}>
            <IconButton
                size='small'
                onClick={() => { void onCopy(field); }}
                disabled={!field}
                aria-label={label}
            >
                <ContentCopyIcon fontSize='small' />
            </IconButton>
        </Tooltip>
    );

    return (
        <Section
            title='登录凭据'
            hint='保存后可随时一键复制；凭据会随备份文件一起导出，请妥善保管备份。'
        >
            <Stack
                direction={{ xs: "column", sm: "row" }}
                spacing={1.5}
                sx={{ gap: { xs: 1.5, sm: 1.5 } }}
            >
                <TextField
                    id='username'
                    // name 刻意不叫 username：浏览器靠「名字 + 类型」猜这是登录表单，
                    // 叫了它就会拿导航站自己的登录凭据来填卡片的账号框
                    name='site-account'
                    label='账号'
                    fullWidth
                    value={username}
                    onChange={onChange}
                    placeholder='登录用户名 / 邮箱 / 手机号'
                    variant='outlined'
                    size='small'
                    autoComplete='off'
                    slotProps={{
                        input: {
                            endAdornment: (
                                <InputAdornment position='end'>
                                    {copyButton("username", "复制账号")}
                                </InputAdornment>
                            ),
                        },
                        htmlInput: { ...SECRET_IGNORE_ATTRS }
                    }} />
                <TextField
                    id='password'
                    // 同上：不叫 password、不写 new-password。
                    // 光靠名字和 autocomplete 挡不住 —— Chrome 有 formless 检测，
                    // 没有 <form> 它照样提示保存。真正的办法是让浏览器认不出这是
                    // 密码字段：type 换成 text + CSS 遮蔽（见 utils/secretInput.ts）
                    name='site-secret'
                    label='密码'
                    fullWidth
                    type={secretInputType(showPassword)}
                    sx={secretInputSx(showPassword)}
                    value={password}
                    onChange={onChange}
                    placeholder='登录密码'
                    variant='outlined'
                    size='small'
                    autoComplete='off'
                    slotProps={{
                        input: {
                            endAdornment: (
                                <InputAdornment position='end'>
                                    <IconButton
                                        size='small'
                                        onClick={onTogglePassword}
                                        aria-label={showPassword ? "隐藏密码" : "显示密码"}
                                        edge={password ? undefined : "end"}
                                    >
                                        {showPassword ? (
                                            <VisibilityOffIcon fontSize='small' />
                                        ) : (
                                            <VisibilityIcon fontSize='small' />
                                        )}
                                    </IconButton>
                                    {copyButton("password", "复制密码")}
                                </InputAdornment>
                            ),
                        },
                        htmlInput: { ...SECRET_IGNORE_ATTRS }
                    }} />
            </Stack>
        </Section>
    );
}
