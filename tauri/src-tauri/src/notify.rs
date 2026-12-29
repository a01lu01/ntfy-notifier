use std::sync::atomic::{AtomicBool, Ordering};
use winrt_notification::{Sound, Toast};

static FALLBACK_DIALOG_OPEN: AtomicBool = AtomicBool::new(false);

struct FallbackDialogGuard;

impl FallbackDialogGuard {
    fn try_acquire() -> Option<Self> {
        FALLBACK_DIALOG_OPEN
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self)
    }
}

impl Drop for FallbackDialogGuard {
    fn drop(&mut self) {
        FALLBACK_DIALOG_OPEN.store(false, Ordering::Release);
    }
}

pub fn show(title: &str, message: &str, app_id: &str) -> bool {
    let result = Toast::new(app_id)
        .title(title)
        .text1(message)
        .sound(Some(Sound::Default))
        .show();
    match result {
        Ok(_) => true,
        Err(error) => {
            eprintln!("[ntfy] Windows Toast 通知显示失败：{error}");
            message_box(title, message);
            false
        }
    }
}

fn message_box(title: &str, message: &str) {
    let Some(_guard) = FallbackDialogGuard::try_acquire() else {
        eprintln!("[ntfy] 已有兜底提示窗打开，跳过重复模态弹窗");
        return;
    };

    use winapi::um::winuser::{MessageBoxW, MB_ICONINFORMATION, MB_OK};
    let title_w: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
    let msg_w: Vec<u16> = message.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            msg_w.as_ptr(),
            title_w.as_ptr(),
            MB_OK | MB_ICONINFORMATION,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fallback_dialog_guard_blocks_concurrent_modals_and_resets_on_drop() {
        let first = FallbackDialogGuard::try_acquire();
        assert!(first.is_some());
        assert!(FallbackDialogGuard::try_acquire().is_none());

        drop(first);

        assert!(FallbackDialogGuard::try_acquire().is_some());
    }
}
