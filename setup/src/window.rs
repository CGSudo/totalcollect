//! The Setup window: a native frame with the logo at once, then `ui/setup.html` in WebView2 on top of it.
//! Without WebView2 the same steps run behind plain Windows dialogs.
use crate::flow::{self, Fail, Host};
use crate::win::{self, Windows};
use crate::{act, report};
use serde_json::json;
use std::cell::{Cell, RefCell};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicIsize, Ordering::SeqCst};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::*;
use windows::core::{w, Interface, BOOL, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Dwm::*;
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::System::Com::*;
use windows::Win32::System::Console::*;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Registry::*;
use windows::Win32::System::SystemInformation::GetSystemTimePreciseAsFileTime;
use windows::Win32::System::Threading::{CreateMutexW, GetCurrentProcess, GetProcessTimes};
use windows::Win32::UI::Controls::LoadIconWithScaleDown;
use windows::Win32::UI::HiDpi::*;
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::*;

const PAGE: &str = include_str!(concat!(env!("OUT_DIR"), "/setup.html"));
const TITLE: PCWSTR = w!("TotalCollect Setup");
const CLASS: PCWSTR = w!("TotalCollectSetup");
const TELL: u32 = WM_APP + 1; // lParam: Box<String>, JSON for the page
const NO_VIEW: u32 = WM_APP + 2; // WebView2 is missing or failed
// Page pixels. The logo's place matches #stage in setup.html, so the page takes over without a jump.
const SIZE: (i32, i32) = (720, 560);
const LOGO_CENTRE: i32 = 164;
const LOGO: i32 = 169; // 210 px artwork, of which the icon holds 412/512

static WINDOW: AtomicIsize = AtomicIsize::new(0);
static BUSY: AtomicBool = AtomicBool::new(false);
static EXIT: AtomicI32 = AtomicI32::new(8);
static REMOVE: AtomicBool = AtomicBool::new(false);
thread_local! {
    static VIEW: RefCell<Option<(ICoreWebView2Controller, ICoreWebView2)>> = const { RefCell::new(None) };
    static SHOWN: Cell<bool> = const { Cell::new(false) };
    static FAILED: Cell<bool> = const { Cell::new(false) };
}

fn hwnd() -> HWND {
    HWND(WINDOW.load(SeqCst) as _)
}
fn host() -> Windows {
    Windows { tell: Some(tell), print: false, log_file: Some(win::log_path()) }
}
/// Sends a message to the page from any thread.
fn tell(message: serde_json::Value) {
    let text = Box::into_raw(Box::new(message.to_string()));
    unsafe {
        if PostMessageW(Some(hwnd()), TELL, WPARAM(0), LPARAM(text as isize)).is_err() {
            drop(Box::from_raw(text));
        }
    }
}

/// Text output for a program without its own console, unless the caller redirected it.
pub fn attach_console() {
    unsafe {
        if GetStdHandle(STD_OUTPUT_HANDLE).map_or(true, |h| h.is_invalid() || h.0.is_null()) {
            let _ = AttachConsole(ATTACH_PARENT_PROCESS);
        }
    }
}

fn since_start() -> f64 {
    let ticks = |t: FILETIME| ((t.dwHighDateTime as u64) << 32 | t.dwLowDateTime as u64) as f64 / 10_000.0;
    let (mut made, mut a, mut b, mut c) = Default::default();
    unsafe {
        let _ = GetProcessTimes(GetCurrentProcess(), &mut made, &mut a, &mut b, &mut c);
        ticks(GetSystemTimePreciseAsFileTime()) - ticks(made)
    }
}

fn dark() -> bool {
    let (mut light, mut size) = (1u32, 4u32);
    unsafe {
        let _ = RegGetValueW(HKEY_CURRENT_USER, w!(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"), w!("AppsUseLightTheme"),
            RRF_RT_REG_DWORD, None, Some(&mut light as *mut u32 as _), Some(&mut size));
    }
    light == 0
}
/// The page background, the same values as --back in setup.html.
fn back() -> (u8, u8, u8) {
    if dark() { (0x17, 0x17, 0x18) } else { (0xfb, 0xfb, 0xfa) }
}
fn colour((r, g, b): (u8, u8, u8)) -> COLORREF {
    COLORREF(r as u32 | (g as u32) << 8 | (b as u32) << 16)
}
unsafe fn dress(window: HWND) {
    let (night, caption) = (BOOL::from(dark()), colour(back()));
    let _ = DwmSetWindowAttribute(window, DWMWA_USE_IMMERSIVE_DARK_MODE, &night as *const _ as _, 4);
    let _ = DwmSetWindowAttribute(window, DWMWA_CAPTION_COLOR, &caption as *const _ as _, 4);
    let (r, g, b) = back();
    VIEW.with_borrow(|view| {
        if let Some(Ok(controller)) = view.as_ref().map(|(c, _)| c.cast::<ICoreWebView2Controller2>()) {
            let _ = controller.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR { A: 255, R: r, G: g, B: b });
        }
    });
    let _ = InvalidateRect(Some(window), None, true);
}

pub fn run(remove: bool, plain: bool) -> i32 {
    REMOVE.store(remove, SeqCst);
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        // A second double-click brings the first Setup forward.
        let _one = CreateMutexW(None, false, w!("Local\\TotalCollectSetup"));
        if GetLastError() == ERROR_ALREADY_EXISTS {
            if let Ok(first) = FindWindowW(CLASS, None) {
                let _ = ShowWindow(first, SW_RESTORE);
                let _ = SetForegroundWindow(first);
            }
            return 8;
        }
        host().log(&format!("Setup {} opened", flow::VERSION));
        if plain || !open_window() {
            return dialogs(remove);
        }
        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).0 > 0 {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
        if let Some((controller, _)) = VIEW.take() {
            let _ = controller.Close();
        }
    }
    if FAILED.get() {
        return dialogs(remove);
    }
    EXIT.load(SeqCst)
}

unsafe fn open_window() -> bool {
    let Ok(module) = GetModuleHandleW(None) else { return false };
    let class = WNDCLASSW {
        lpfnWndProc: Some(on_message),
        hInstance: module.into(),
        hIcon: LoadIconW(Some(module.into()), PCWSTR(1 as _)).unwrap_or_default(),
        hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
        lpszClassName: CLASS,
        ..Default::default()
    };
    RegisterClassW(&class);
    let style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX;
    let mut cursor = POINT::default();
    let _ = GetCursorPos(&mut cursor);
    // Created hidden on the monitor in use, then sized for that monitor's scale.
    let Ok(window) = CreateWindowExW(WINDOW_EX_STYLE(0), CLASS, TITLE, style, cursor.x, cursor.y, 0, 0, None, None, Some(module.into()), None)
    else { return false };
    WINDOW.store(window.0 as isize, SeqCst);
    let dpi = GetDpiForWindow(window) as i32;
    let mut frame = RECT { left: 0, top: 0, right: SIZE.0 * dpi / 96, bottom: SIZE.1 * dpi / 96 };
    let _ = AdjustWindowRectExForDpi(&mut frame, style, false, WINDOW_EX_STYLE(0), dpi as u32);
    let mut monitor = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
    let _ = GetMonitorInfoW(MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST), &mut monitor);
    let work = monitor.rcWork;
    let width = (frame.right - frame.left).min(work.right - work.left);
    let height = (frame.bottom - frame.top).min(work.bottom - work.top);
    let _ = SetWindowPos(window, None, work.left + (work.right - work.left - width) / 2, work.top + (work.bottom - work.top - height) / 2,
        width, height, SWP_NOZORDER | SWP_NOACTIVATE);
    dress(window);
    let _ = ShowWindow(window, SW_SHOWDEFAULT);
    let _ = UpdateWindow(window);
    host().log(&format!("Window on screen after {:.0} ms", since_start()));
    if let Err(error) = create_view(window) {
        no_view(error);
    }
    true
}

fn no_view(error: windows::core::Error) {
    host().log(&format!("No WebView2, using plain dialogs: {error}"));
    unsafe {
        let _ = PostMessageW(Some(hwnd()), NO_VIEW, WPARAM(0), LPARAM(0));
    }
}

unsafe fn create_view(window: HWND) -> windows::core::Result<()> {
    let data = HSTRING::from(std::env::temp_dir().join("TotalCollect-Setup-WebView2").as_os_str());
    CreateCoreWebView2EnvironmentWithOptions(None, &data, None, &CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |result, environment| {
        let made = result.and_then(|()| environment.ok_or_else(|| E_POINTER.into())).and_then(|environment: ICoreWebView2Environment| {
            environment.CreateCoreWebView2Controller(window, &CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |result, controller| {
                let made = result.and_then(|()| controller.ok_or_else(|| E_POINTER.into())).and_then(|controller| fill_view(window, controller));
                if let Err(error) = made {
                    no_view(error);
                }
                Ok(())
            })))
        });
        if let Err(error) = made {
            no_view(error);
        }
        Ok(())
    })))
}

unsafe fn fill_view(window: HWND, controller: ICoreWebView2Controller) -> windows::core::Result<()> {
    let view = controller.CoreWebView2()?;
    let settings = view.Settings()?;
    settings.SetAreDevToolsEnabled(false)?;
    settings.SetAreDefaultContextMenusEnabled(false)?;
    settings.SetIsStatusBarEnabled(false)?;
    settings.SetIsZoomControlEnabled(false)?;
    settings.SetAreHostObjectsAllowed(false)?;
    let mut token = 0;
    view.add_WebMessageReceived(&WebMessageReceivedEventHandler::create(Box::new(|_, event| {
        let mut text = PWSTR::null();
        if let Some(event) = event {
            if event.TryGetWebMessageAsString(&mut text).is_ok() {
                on_page(&take_pwstr(text));
            }
        }
        Ok(())
    })), &mut token)?;
    // The page never leaves itself: links go to the browser through `open`.
    let first = Cell::new(true);
    view.add_NavigationStarting(&NavigationStartingEventHandler::create(Box::new(move |_, event| {
        match event {
            Some(event) if !first.replace(false) => event.SetCancel(true),
            _ => Ok(()),
        }
    })), &mut token)?;
    view.add_NewWindowRequested(&NewWindowRequestedEventHandler::create(Box::new(|_, event| event.map_or(Ok(()), |e| e.SetHandled(true)))), &mut token)?;
    let mut area = RECT::default();
    GetClientRect(window, &mut area)?;
    controller.SetBounds(area)?;
    controller.SetIsVisible(false)?; // the native logo stays until the page has drawn itself
    view.NavigateToString(&HSTRING::from(PAGE))?;
    VIEW.set(Some((controller, view)));
    dress(window);
    Ok(())
}

fn send_state() {
    let host = host();
    tell(json!({"type": "state", "version": flow::VERSION, "installed": flow::installed(&host).unwrap_or_default(), "remove": REMOVE.load(SeqCst),
        "creativeCloud": host.adobe_installer().is_some(), "open": host.open_apps()}));
}

fn on_page(message: &str) {
    match message {
        "ready" => {
            send_state();
            unsafe { SetTimer(Some(hwnd()), 1, 500, None) };
        }
        "drawn" => VIEW.with_borrow(|view| unsafe {
            if let (Some((controller, _)), false) = (view, SHOWN.replace(true)) {
                let _ = controller.SetIsVisible(true);
                let _ = controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
                host().log(&format!("Page on screen after {:.0} ms", since_start()));
            }
        }),
        "install" | "remove" => start(message == "remove"),
        "close" => unsafe {
            let _ = PostMessageW(Some(hwnd()), WM_CLOSE, WPARAM(0), LPARAM(0));
        },
        _ => {
            // Only these addresses can be opened from the page.
            let target = match message {
                "open:linkedin" => HSTRING::from("https://www.linkedin.com/in/cgsudo"),
                "open:creativecloud" => HSTRING::from("https://creativecloud.adobe.com/apps/download/creative-cloud"),
                "open:log" => HSTRING::from(win::log_path().as_os_str()),
                _ => return,
            };
            unsafe { ShellExecuteW(Some(hwnd()), w!("open"), &target, None, None, SW_SHOWNORMAL) };
        }
    }
}

fn start(remove: bool) {
    if BUSY.swap(true, SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        let host = host();
        let result = act(&host, remove);
        EXIT.store(report(&host, &result), SeqCst);
        BUSY.store(false, SeqCst);
        tell(match result {
            Ok(()) => json!({"type": "done", "removed": remove}),
            Err(Fail::AppsOpen(open)) => json!({"type": "wait", "open": open}),
            Err(fail) => {
                let (what, fix) = fail.words();
                json!({"type": "fail", "code": fail.code(), "what": what, "fix": fix, "detail": fail.detail()})
            }
        });
    });
}

unsafe fn paint(window: HWND) {
    let mut work = PAINTSTRUCT::default();
    let canvas = BeginPaint(window, &mut work);
    let mut area = RECT::default();
    let _ = GetClientRect(window, &mut area);
    let brush = CreateSolidBrush(colour(back()));
    FillRect(canvas, &area, brush);
    let _ = DeleteObject(brush.into());
    if !SHOWN.get() {
        let dpi = GetDpiForWindow(window) as i32;
        let size = LOGO * dpi / 96;
        // setup.html moves the logo up on short screens, at the same height.
        let centre = if area.bottom * 96 / dpi <= 500 { LOGO_CENTRE - 35 } else { LOGO_CENTRE };
        if let (Ok(module), y) = (GetModuleHandleW(None), centre * dpi / 96 - size / 2) {
            if let Ok(icon) = LoadIconWithScaleDown(Some(module.into()), PCWSTR(1 as _), size, size) {
                let _ = DrawIconEx(canvas, (area.right - size) / 2, y, icon, size, size, 0, None, DI_NORMAL);
                let _ = DestroyIcon(icon);
            }
        }
    }
    let _ = EndPaint(window, &work);
}

unsafe extern "system" fn on_message(window: HWND, message: u32, wide: WPARAM, long: LPARAM) -> LRESULT {
    match message {
        WM_PAINT => paint(window),
        WM_ERASEBKGND => return LRESULT(1),
        WM_SIZE => VIEW.with_borrow(|view| {
            let mut area = RECT::default();
            if let (Some((controller, _)), Ok(())) = (view, GetClientRect(window, &mut area)) {
                let _ = controller.SetBounds(area);
            }
        }),
        WM_MOVE => VIEW.with_borrow(|view| {
            if let Some((controller, _)) = view {
                let _ = controller.NotifyParentWindowPositionChanged();
            }
        }),
        WM_SETFOCUS => VIEW.with_borrow(|view| {
            if let (Some((controller, _)), true) = (view, SHOWN.get()) {
                let _ = controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
            }
        }),
        WM_DPICHANGED => {
            let to = &*(long.0 as *const RECT);
            let _ = SetWindowPos(window, None, to.left, to.top, to.right - to.left, to.bottom - to.top, SWP_NOZORDER | SWP_NOACTIVATE);
        }
        WM_SETTINGCHANGE => dress(window),
        WM_TIMER => {
            if !BUSY.load(SeqCst) {
                send_state();
            }
        }
        TELL => {
            let text = Box::from_raw(long.0 as *mut String);
            VIEW.with_borrow(|view| {
                if let Some((_, view)) = view {
                    let _ = view.PostWebMessageAsJson(&HSTRING::from(text.as_str()));
                }
            });
        }
        NO_VIEW => {
            FAILED.set(true);
            let _ = DestroyWindow(window);
        }
        WM_CLOSE => {
            // Never stop half way: Premiere could be left without the panel.
            if BUSY.load(SeqCst) {
                tell(json!({"type": "busy"}));
            } else {
                let _ = DestroyWindow(window);
            }
        }
        WM_DESTROY => PostQuitMessage(0),
        _ => return DefWindowProcW(window, message, wide, long),
    }
    LRESULT(0)
}

/// The same work behind plain dialogs, for a PC without WebView2.
fn dialogs(remove: bool) -> i32 {
    let ask = |text: &str, kind| unsafe { MessageBoxW(None, &HSTRING::from(text), TITLE, kind | MB_SETFOREGROUND) };
    let host = Windows { tell: None, print: false, log_file: Some(win::log_path()) };
    let question = if remove { "Remove TotalCollect from Premiere Pro?".into() }
        else { format!("Install TotalCollect {} for Premiere Pro?\n\nSave your work and close Premiere Pro, After Effects and Media Encoder first.", flow::VERSION) };
    if ask(&question, MB_OKCANCEL | MB_ICONQUESTION) != IDOK {
        return 8;
    }
    loop {
        let result = act(&host, remove);
        let code = report(&host, &result);
        let Err(fail) = result else {
            ask(if remove { "TotalCollect is removed." } else { "TotalCollect is ready.\n\nOpen Premiere Pro, then choose Window > UXP Plugins > TotalCollect." },
                MB_OK | MB_ICONINFORMATION);
            return code;
        };
        let (what, fix) = fail.words();
        if ask(&format!("{what}\n\n{fix}"), MB_RETRYCANCEL | MB_ICONWARNING) != IDRETRY {
            return code;
        }
    }
}
