import { auth, db, rtdb } from "./firebase.js";
import {
    GoogleAuthProvider,
    GithubAuthProvider,
    signInWithPopup,
    signInWithCustomToken,
    signOut,
    updateProfile,
    onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/11.9.1/firebase-auth.js";
import {
    collection,
    doc,
    getDocs,
    getDocFromServer,
    query,
    runTransaction,
    serverTimestamp,
    setDoc,
    where
} from "https://www.gstatic.com/firebasejs/11.9.1/firebase-firestore.js";
import { ref, runTransaction as rtdbTransaction } from "https://www.gstatic.com/firebasejs/11.9.1/firebase-database.js";

const CACHE_KEY = "userData";
const UPDATE_INTERVAL = 10 * 60 * 1000;
const OTP_STORAGE_KEY = "otpState";
const OTP_TTL_MS = 10 * 60 * 1000;
const DEFAULT_AVATAR = "https://0xdya.vercel.app/img/user.jpg";

const cleanUsername = s => String(s || "").normalize("NFC")
    .replace(/[\u0640\u200B-\u200F\u202A-\u202E\uFEFF]/g, "")
    .replace(/\s+/g, "_")
    .replace(/[^\u0621-\u063A\u0641-\u064A\u0660-\u0669a-zA-Z0-9_]/g, "")
    .slice(0, 30);

function parseUsername(raw) {
    const name = cleanUsername(raw).replace(/_+/g, "_").replace(/^_+|_+$/g, "");
    const lower = name.toLowerCase();
    if (name.length < 3) return { ok: false, error: "🛇 لازم الاسم يكون 3 حروف على الأقل" };
    if (!/[\u0621-\u063A\u0641-\u064A\u0660-\u0669a-zA-Z0-9]/.test(name)) return { ok: false, error: "الاسم غير صالح" };
    return { ok: true, name, lower };
}

async function isNameTaken(name, lower, excludeUid) {
    const [uSnap, qLower, qExact] = await Promise.all([
        getDocFromServer(doc(db, "usernames", lower)).catch(() => null),
        getDocs(query(collection(db, "users"), where("nameLower", "==", lower))),
        getDocs(query(collection(db, "users"), where("name", "==", name)))
    ]);
    if (uSnap?.exists() && uSnap.data()?.uid !== excludeUid) return true;
    if (qLower.docs.some(d => d.id !== excludeUid) || qExact.docs.some(d => d.id !== excludeUid)) return true;
    if (lower !== name) {
        const all = await getDocs(collection(db, "users"));
        return all.docs.some(d => d.id !== excludeUid && String(d.data()?.name || "").normalize("NFC").trim().toLowerCase() === lower);
    }
    return false;
}

async function hasOlderDuplicate(name, uid, myCreatedAt) {
    const clean = String(name || "").normalize("NFC").trim();
    const lower = clean.toLowerCase();
    const [qL, qE] = await Promise.all([
        getDocs(query(collection(db, "users"), where("nameLower", "==", lower))),
        getDocs(query(collection(db, "users"), where("name", "==", clean)))
    ]);
    const toMs = ts => ts?.toMillis?.() ?? (typeof ts?.seconds === "number" ? ts.seconds * 1000 : Number.POSITIVE_INFINITY);
    const myMs = toMs(myCreatedAt);
    const seen = new Map();
    [...qL.docs, ...qE.docs].forEach(d => seen.set(d.id, d));
    return [...seen.values()].some(d => d.id !== uid && (toMs(d.data()?.createdAt) < myMs || (toMs(d.data()?.createdAt) === myMs && d.id < uid)));
}

let pendingOtpEmail = "";
let otpExpiresAt = 0;
let otpExpiryTimer;

function saveOtpState() {
    if (!pendingOtpEmail) {
        localStorage.removeItem(OTP_STORAGE_KEY);
        return;
    }
    localStorage.setItem(OTP_STORAGE_KEY, JSON.stringify({
        visible: elements.otpModal?.style.display === "flex",
        expiresAt: otpExpiresAt
    }));
}

function restoreOtpState() {
    try {
        const raw = localStorage.getItem(OTP_STORAGE_KEY);
        if (!raw) return;
        const state = JSON.parse(raw);
        if (state?.email || state?.code) { localStorage.removeItem(OTP_STORAGE_KEY); return; }
        if (!state.expiresAt || state.expiresAt <= Date.now()) { clearOtpState(); return; }
        otpExpiresAt = state.expiresAt;
        if (state.visible && elements.otpModal) {
            elements.otpModal.style.display = "flex";
            requestAnimationFrame(() => elements.otpInput?.focus());
        }
        scheduleOtpExpiry();
    } catch {
        localStorage.removeItem(OTP_STORAGE_KEY);
    }
}

function clearOtpState() {
    pendingOtpEmail = "";
    otpExpiresAt = 0;
    clearTimeout(otpExpiryTimer);
    localStorage.removeItem(OTP_STORAGE_KEY);
    if (elements.otpInput) elements.otpInput.value = "";
    if (elements.otpModal) elements.otpModal.style.display = "none";
}

function scheduleOtpExpiry() {
    clearTimeout(otpExpiryTimer);
    const remainingMs = otpExpiresAt - Date.now();
    if (remainingMs <= 0) { clearOtpState(); return; }
    otpExpiryTimer = setTimeout(clearOtpState, remainingMs);
}

const providers = { google: new GoogleAuthProvider(), github: new GithubAuthProvider() };

const elements = {
    continuewith: document.getElementById("continuewith"),
    loginBtns: document.getElementById("login-buttons"),
    userSection: document.getElementById("userSection"),
    userInfo: document.getElementById("userInfo"),
    userComand: document.getElementById("userComand"),
    loginComand: document.getElementById("loginComand"),
    userName: document.getElementById("userName"),
    userPhoto: document.getElementById("userPhoto"),
    errorEl: document.getElementById("error"),
    message: document.getElementById("message"),
    loader: document.getElementById("loader"),
    emailInput: document.getElementById("emailInput"),
    otpModal: document.getElementById("otpModal"),
    otpInput: document.getElementById("otpInput"),
    confirmOtpBtn: document.getElementById("confirmOtpBtn"),
    userPhotoContainer: document.getElementById("userPhotoContainer")
};

function showLoggedIn() {
    if (elements.loginBtns) elements.loginBtns.style.display = "none";
    if (elements.continuewith) elements.continuewith.style.display = "none";
    if (elements.userSection) elements.userSection.style.display = "block";
    if (elements.userInfo) elements.userInfo.style.display = "flex";
    if (elements.userComand) elements.userComand.style.display = "block";
    if (elements.loginComand) elements.loginComand.style.display = "block";
}

function showLoggedOut() {
    if (elements.loginBtns) elements.loginBtns.style.display = "block";
    if (elements.continuewith) elements.continuewith.style.display = "block";
    if (elements.userSection) elements.userSection.style.display = "none";
    if (elements.userInfo) elements.userInfo.style.display = "none";
    if (elements.userComand) elements.userComand.style.display = "none";
    if (elements.loginComand) elements.loginComand.style.display = "block";
    if (elements.message) elements.message.textContent = "";
}

function applyUserUI(photo, name, isLoggedIn = Boolean(name || photo)) {
    if (!elements.userPhotoContainer) return;
    elements.userPhotoContainer.innerHTML = isLoggedIn
        ? `<a class="user_photo_href nav-item" href="../profile/"><img src="${photo || "../img/user.jpg"}" alt="${name || "البروفايل"}"> <span class="nav-text">البروفايل</span></a>`
        : `<a href="./" class="nav-item active"><svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg><span class="nav-text">انضمام</span></a>`;
}

async function initUserData(user) {
    const userRef = doc(db, "users", user.uid);
    const defaultPhoto = user.photoURL || DEFAULT_AVATAR;
    if (elements.userPhoto) elements.userPhoto.src = defaultPhoto;

    try {
        const snap = await getDocFromServer(userRef);
        const data = snap.exists() ? snap.data() : null;
        const resolvedPhoto = data?.photo || defaultPhoto;
        if (!data?.name) {
            showUsernameModal(user, userRef, resolvedPhoto, false);
            return;
        }
        if (await hasOlderDuplicate(data.name, user.uid, data.createdAt)) {
            showUsernameModal(user, userRef, resolvedPhoto, true);
            return;
        }
        if (elements.userName) elements.userName.textContent = data.name;
        if (elements.userPhoto) elements.userPhoto.src = resolvedPhoto;
        applyUserUI(resolvedPhoto, data.name, true);
        await setDoc(userRef, { lastLogin: serverTimestamp(), ...(!data.photo ? { photo: defaultPhoto } : {}) }, { merge: true });
        localStorage.setItem(CACHE_KEY, JSON.stringify({ uid: user.uid, photo: resolvedPhoto, name: data.name, lastUpdate: Date.now() }));
    } catch (err) {
        console.error("Firestore error:", err);
        if (elements.errorEl) elements.errorEl.textContent = "<3 error loading profile: " + err.code;
    }
}

function showUsernameModal(user, userRef, defaultPhoto, isRename = false) {
    const nameModal = document.getElementById("nameModal");
    const nameInput = document.getElementById("nameInput");
    const saveNameBtn = document.getElementById("saveNameBtn");
    const nameStatus = document.getElementById("nameStatus");
    if (!nameModal || !nameInput || !saveNameBtn) return;

    const setStatus = (text = "", kind = "") => {
        if (!nameStatus) return;
        nameStatus.textContent = text;
        nameStatus.className = kind ? `name-status ${kind}` : "name-status";
    };

    nameModal.style.display = "flex";
    nameInput.value = "";
    saveNameBtn.disabled = false;
    setStatus(isRename ? "اسمك الحالي مكرر مع حساب أقدم، اختر اسماً فريداً لحسابك" : "", isRename ? "err" : "");
    requestAnimationFrame(() => nameInput.focus());

    let timer, seq = 0;
    nameInput.oninput = () => {
        nameInput.value = cleanUsername(nameInput.value);
        clearTimeout(timer);
        if (!nameInput.value.trim()) { setStatus(); return; }
        const parsed = parseUsername(nameInput.value);
        if (!parsed.ok) { setStatus(parsed.error, "err"); return; }
        const cur = ++seq;
        setStatus("جاري التحقق...", "checking");
        timer = setTimeout(async () => {
            try {
                const taken = await isNameTaken(parsed.name, parsed.lower, user.uid);
                if (cur === seq) setStatus(taken ? "اسم المستخدم مستعمل بالفعل ✖" : "اسم المستخدم متاح ✔", taken ? "err" : "ok");
            } catch {
                if (cur === seq) setStatus();
            }
        }, 300);
    };

    nameInput.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); saveNameBtn.click(); } };

    saveNameBtn.onclick = async () => {
        const parsed = parseUsername(nameInput.value);
        if (!parsed.ok) { setStatus(parsed.error, "err"); return; }
        saveNameBtn.disabled = true;
        setStatus("جاري الحفظ...", "checking");

        try {
            if (await isNameTaken(parsed.name, parsed.lower, user.uid)) {
                setStatus("اسم المستخدم هذا مستعمل بالفعل ✖", "err");
                saveNameBtn.disabled = false;
                return;
            }
            const payload = isRename
                ? { name: parsed.name, nameLower: parsed.lower, lastLogin: serverTimestamp() }
                : {
                    uid: user.uid, name: parsed.name, nameLower: parsed.lower, photo: defaultPhoto,
                    createdAt: serverTimestamp(), lastLogin: serverTimestamp(), role: "user",
                    hidden: false, verified: false, bio: "", banner: "",
                    social: { github: "", twitter: "", website: "" }
                };
            try {
                await runTransaction(db, async tx => {
                    const uRef = doc(db, "usernames", parsed.lower);
                    const uSnap = await tx.get(uRef);
                    if (uSnap.exists() && uSnap.data()?.uid !== user.uid) throw new Error("taken");
                    tx.set(uRef, { uid: user.uid, name: parsed.name });
                    tx.set(userRef, payload, { merge: true });
                });
            } catch (txErr) {
                if (txErr.message === "taken") throw txErr;
                if (txErr.code !== "permission-denied") throw txErr;
                await setDoc(userRef, payload, { merge: true });
            }

            await updateProfile(user, { displayName: parsed.name }).catch(() => {});
            if (!isRename) await rtdbTransaction(ref(rtdb, "users_count"), c => (c || 0) + 1).catch(() => {});
            if (elements.userName) elements.userName.textContent = parsed.name;
            applyUserUI(defaultPhoto, parsed.name, true);
            nameModal.style.display = "none";
            localStorage.setItem(CACHE_KEY, JSON.stringify({ uid: user.uid, photo: defaultPhoto, name: parsed.name, lastUpdate: Date.now() }));
            alert(isRename ? "تم تحديث اسم المستخدم ✔" : "تم صنع الحساب ✔");
        } catch (err) {
            setStatus(err.message === "taken" ? "اسم المستخدم هذا مستعمل بالفعل ✖" : ("فشل التسجيل: " + (err.code || err.message)), "err");
            saveNameBtn.disabled = false;
        }
    };
}

async function loginWithProvider(provider) {
    if (elements.errorEl) elements.errorEl.textContent = "";
    try {
        await signInWithPopup(auth, provider);
    } catch (err) {
        if (err.code === "auth/account-exists-with-different-credential") {
            elements.errorEl.textContent = "⚠️ هدا الحساب مستعمل من قبل فالموقع بطريقة مختلفة، اعد التسجيل بنفس الطريقة (google, github او email).";
        } else if (err.code !== "auth/popup-closed-by-user") {
            elements.errorEl.textContent = "<3 فشل التسجيل: " + err.code;
        }
    }
}

async function confirmOtpCode() {
    const email = pendingOtpEmail;
    const code = elements.otpInput.value.trim();
    if (!email) { if (elements.errorEl) elements.errorEl.textContent = "يرجى طلب رمز جديد أولاً"; return; }
    if (!/^\d{6}$/.test(code)) { if (elements.errorEl) elements.errorEl.textContent = " ادخل رمزاً مكون من 6 أرقام"; return; }

    try {
        const response = await fetch("/api/verify-otp", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email, code })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "<3 فشل التحقق من الرمز");
        if (elements.otpModal) elements.otpModal.style.display = "none";
        clearOtpState();
        if (elements.loader) elements.loader.style.display = "flex";
        await signInWithCustomToken(auth, data.token);
    } catch (err) {
        if (elements.errorEl) elements.errorEl.textContent = err.message || "<3 فشل التحقق من الرمز";
    }
}

document.addEventListener("DOMContentLoaded", () => {
    try {
        const d = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
        applyUserUI(d?.photo, d?.name, Boolean(d?.name || d?.uid));
    } catch { applyUserUI(null, null, false); }

    onAuthStateChanged(auth, async user => {
        if (elements.loader) elements.loader.style.display = "none";
        if (user) {
            showLoggedIn();
            if (elements.message) elements.message.innerHTML = "تم التسجيل بنجاح 🐧";
            let cached = {};
            try { cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "{}"); } catch {}
            const validCache = cached.uid === user.uid && Boolean(cached.name);
            if (validCache) {
                if (elements.userName) elements.userName.textContent = cached.name;
                if (elements.userPhoto) elements.userPhoto.src = cached.photo || user.photoURL || DEFAULT_AVATAR;
                applyUserUI(cached.photo || user.photoURL, cached.name, true);
            } else {
                applyUserUI(user.photoURL, null, true);
            }
            if (!validCache || Date.now() - (cached.lastUpdate || 0) > UPDATE_INTERVAL) {
                await initUserData(user);
            }
        } else {
            showLoggedOut();
            localStorage.removeItem(CACHE_KEY);
            applyUserUI(null, null, false);
        }
    });

    restoreOtpState();

    document.getElementById("logoutBtn")?.addEventListener("click", () => { localStorage.removeItem(CACHE_KEY); return signOut(auth); });
    document.getElementById("googleLogin")?.addEventListener("click", () => loginWithProvider(providers.google));
    document.getElementById("githubLogin")?.addEventListener("click", () => loginWithProvider(providers.github));
    document.getElementById("cancelOtpBtn")?.addEventListener("click", clearOtpState);
    document.getElementById("sendLoginLink")?.addEventListener("click", async () => {
        const email = elements.emailInput.value.trim();
        const allowedEmailDomains = ["gmail.com", "proton.me", "protonmail.com", "pm.me", "outlook.com", "yahoo.com"];
        const emailDomain = email.toLowerCase().split("@")[1];
        if (!email.includes("@")) { if (elements.errorEl) elements.errorEl.textContent = "._. ادخل بريداً إلكترونياً صحيحاً"; return; }
        if (!allowedEmailDomains.includes(emailDomain)) { if (elements.errorEl) elements.errorEl.textContent = "مسموح فقط ببريد Gmail أو Proton أو Outlook أو Yahoo"; return; }
        try {
            const response = await fetch("/api/send-otp", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email })
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || "<3 فشل إرسال الرمز");
            pendingOtpEmail = email;
            otpExpiresAt = Date.now() + OTP_TTL_MS;
            elements.otpModal.style.display = "flex";
            elements.otpInput.value = "";
            saveOtpState();
            scheduleOtpExpiry();
            elements.otpInput.focus();
            alert("تم إرسال الرمز إلى بريدك الإلكتروني ✔، (تفقد مجلد الرسائل الغير مرغوب فيها إذا لم تجده فالرسائل الاساسية)");
            elements.emailInput.value = "";
        } catch (err) {
            if (elements.errorEl) elements.errorEl.textContent = err.message || "<3 فشل إرسال الرمز";
        }
    });
    elements.confirmOtpBtn?.addEventListener("click", confirmOtpCode);
    elements.otpInput?.addEventListener("input", e => { e.target.value = e.target.value.replace(/\D/g, "").slice(0, 6); saveOtpState(); });
    elements.otpInput?.addEventListener("keydown", e => {
        if (e.key === "Enter") { e.preventDefault(); document.getElementById("confirmOtpBtn")?.click(); }
        if (!/[0-9]/.test(e.key) && !["Backspace", "Delete", "Tab", "ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) e.preventDefault();
    });
});
