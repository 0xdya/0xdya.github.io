import { auth, db } from "./firebase.js";
import {
    collection, query, where, getDocs,
    doc, getDoc, setDoc, onSnapshot, runTransaction
} from "https://www.gstatic.com/firebasejs/11.9.1/firebase-firestore.js";
import {
    onAuthStateChanged, signOut, updateProfile
} from "https://www.gstatic.com/firebasejs/11.9.1/firebase-auth.js";
import timeAr from "https://cdn.jsdelivr.net/npm/time-ar@2.1.0/+esm";

const MONTHS = [
    "يناير", "فبراير", "مارس", "أبريل", "ماي", "جوان",
    "جويلية", "أوت", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"
];

const cleanUsername = s => String(s || "").normalize("NFC")
    .replace(/[\u0640\u200B-\u200F\u202A-\u202E\uFEFF]/g, "")
    .replace(/\s+/g, "_")
    .replace(/[^\u0621-\u063A\u0641-\u064A\u0660-\u0669a-zA-Z0-9_]/g, "")
    .slice(0, 30);

function parseUsername(raw) {
    const name = cleanUsername(raw).replace(/_+/g, "_").replace(/^_+|_+$/g, "");
    const lower = name.toLowerCase();
    if (name.length < 3) return { ok: false, error: "لازم الاسم يكون 3 حروف على الأقل" };
    if (!/[\u0621-\u063A\u0641-\u064A\u0660-\u0669a-zA-Z0-9]/.test(name)) return { ok: false, error: "الاسم غير صالح" };
    return { ok: true, name, lower };
}

const profileHref = (name, uid = "", dup = false) =>
    `/@${encodeURIComponent(name || "user").replace(/'/g, "%27")}${dup && uid ? `?uid=${encodeURIComponent(uid)}` : ""}`;

const path = window.location.pathname;
const urlParams = new URLSearchParams(window.location.search);
const uidFromURL = (urlParams.get("uid") || "").trim();
const isOwnProfileRoute = !path.includes("/@") && !urlParams.get("user");
let usernameFromURL = path.includes("/@")
    ? decodeURIComponent(path.split("/@")[1]).split("/")[0]
    : (urlParams.get("user") || "");

const $ = id => document.getElementById(id);
const loadingEl = $("loading"), profileEl = $("profileContainer"), msgBox = $("msgBox");
const currentNameEl = $("currentName"), roleIconsEl = $("roleIcons"), handleEl = $("handleEl");
const photoPreview = $("photoPreview"), bannerImg = $("bannerImg"), bannerWrap = $("bannerWrap"), avatarWrap = $("avatarWrap");
const displayBioEl = $("displayBioInput"), duplicateNoticeEl = $("duplicateNotice");
const statusEl = $("statusEl"), statusText = $("statusText"), statJoined = $("statJoined"), statComments = $("statComments");
const editBtn = $("editBtn"), logoutBtn = $("logoutBtn"), edit_section = $("edit_section");
const displayNameInput = $("displayNameInput"), nameEditStatusEl = $("nameEditStatus");
const bioInput = $("bioInput"), saveAllBtn = $("saveAllBtn"), syncPhotoBtn = $("syncPhotoBtn");
const platformSelect = $("platformSelect"), socialInput = $("socialUsernameInput"), saveSocialBtn = $("saveSocialBtn");
const bannerFile = $("bannerFileInput"), avatarFile = $("avatarFileInput");
const uploadBarWrap = $("uploadBarWrap"), uploadBar = $("uploadBar");

const showMessage = msg => { loadingEl.style.display = "none"; profileEl.style.display = "none"; msgBox.style.display = "block"; msgBox.innerHTML = msg; };
const showProfile = () => { loadingEl.style.display = "none"; msgBox.style.display = "none"; profileEl.style.display = "block"; };
const normSocials = raw => Array.isArray(raw) ? raw : (raw && typeof raw === "object" ? Object.entries(raw).filter(([, v]) => v).map(([p, u]) => ({ platform: p, username: u })) : []);
const toMs = ts => ts?.toMillis?.() ?? (typeof ts?.seconds === "number" ? ts.seconds * 1000 : Number.POSITIVE_INFINITY);

function getRoleBadges(data) {
    let html = "";
    if (data.verified) html += `<img src="https://0xdya.vercel.app/badges/verf.svg" class="role-badge">`;
    if (data.role === "owner") html += `<img src="https://0xdya.vercel.app/badges/server-owner.svg" class="role-badge">`;
    if (data.role === "QA-tester") html += `<img src="https://0xdya.vercel.app/badges/bug-hunter-lv1.svg" class="role-badge">`;
    return html;
}

function setCachedUser(uid, patch) {
    try {
        const cur = JSON.parse(localStorage.getItem("userData") || "{}");
        localStorage.setItem("userData", JSON.stringify({ ...(cur.uid === uid ? cur : {}), ...patch, uid, lastUpdate: Date.now() }));
    } catch {}
}

async function findMatchingDocs(name) {
    const clean = String(name || "").normalize("NFC").trim();
    if (!clean) return [];
    const lower = clean.toLowerCase();
    const [qLower, qExact] = await Promise.all([
        getDocs(query(collection(db, "users"), where("nameLower", "==", lower))),
        getDocs(query(collection(db, "users"), where("name", "==", clean)))
    ]);
    const map = new Map();
    qLower.docs.forEach(d => map.set(d.id, d));
    qExact.docs.forEach(d => map.set(d.id, d));
    return [...map.values()].sort((a, b) => (toMs(a.data()?.createdAt) - toMs(b.data()?.createdAt)) || a.id.localeCompare(b.id));
}

async function isNameTaken(name, lower, excludeUid) {
    const [uSnap, matches] = await Promise.all([
        getDoc(doc(db, "usernames", lower)).catch(() => null),
        findMatchingDocs(name)
    ]);
    if (uSnap?.exists() && uSnap.data()?.uid !== excludeUid) return true;
    if (matches.some(d => d.id !== excludeUid)) return true;
    if (lower !== name) {
        const all = await getDocs(collection(db, "users"));
        return all.docs.some(d => d.id !== excludeUid && String(d.data()?.name || "").normalize("NFC").trim().toLowerCase() === lower);
    }
    return false;
}

function compressImage(file, maxWidth, quality) {
    return new Promise(resolve => {
        const canvas = document.createElement("canvas");
        const img = new Image();
        img.onload = () => {
            const scale = Math.min(1, maxWidth / img.width);
            canvas.width = img.width * scale;
            canvas.height = img.height * scale;
            canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
            URL.revokeObjectURL(img.src);
            resolve(canvas.toDataURL("image/jpeg", quality));
        };
        img.src = URL.createObjectURL(file);
    });
}

async function uploadToImgBB(file, maxWidth, quality) {
    const base64Raw = (await compressImage(file, maxWidth, quality)).split(",")[1];
    const form = new FormData();
    form.append("image", base64Raw);
    form.append("key", IMGBB_KEY);
    uploadBarWrap.style.display = "block";
    uploadBar.style.width = "40%";
    const res = await fetch("https://api.imgbb.com/1/upload", { method: "POST", body: form });
    const data = await res.json();
    uploadBar.style.width = "100%";
    setTimeout(() => { uploadBarWrap.style.display = "none"; uploadBar.style.width = "0%"; }, 400);
    if (!data.success) throw new Error(data.error?.message || "فشل رفع الصورة إلى ImgBB");
    return data.data.url;
}

function applyNavUI(photo, name, isLoggedIn = Boolean(name || photo)) {
    const c = $("userPhotoContainer");
    if (!c) return;
    c.innerHTML = isLoggedIn
        ? `<a class="user_photo_href nav-item" href="${name ? profileHref(name) : "../profile/"}"><img src="${photo || "../img/user.jpg"}"></a>`
        : `<a href="../login/" class="nav-item"><svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg><span class="nav-text">الحساب</span></a>`;
}

try {
    const d = JSON.parse(localStorage.getItem("userData") || "null");
    if (d) applyNavUI(d.photo, d.name, Boolean(d.name || d.uid));
} catch {}

let ownerListenersSet = false;

onAuthStateChanged(auth, async user => {
    if (user) {
        let cached = {};
        try { cached = JSON.parse(localStorage.getItem("userData") || "{}"); } catch {}
        applyNavUI(cached.uid === user.uid ? (cached.photo || user.photoURL) : user.photoURL, cached.uid === user.uid ? cached.name : null, true);
    } else {
        applyNavUI(null, null, false);
    }

    try {
        if (!user && isOwnProfileRoute && !uidFromURL) {
            showMessage(`يجب <a href='../login/' style='color:#1d9bf0'>تسجيل الدخول</a> أولًا.`);
            return;
        }
        if (user && isOwnProfileRoute && !uidFromURL) {
            const snap = await getDoc(doc(db, "users", user.uid));
            if (snap.exists() && snap.data().name) {
                const name = snap.data().name;
                setCachedUser(user.uid, { name, photo: snap.data().photo || user.photoURL || "../img/user.jpg" });
                const matches = await findMatchingDocs(name);
                window.location.replace(profileHref(name, user.uid, matches.some(d => d.id !== user.uid)));
                return;
            }
            showMessage(`لم يتم إعداد الملف الشخصي بعد. <a href='../login/' style='color:#1d9bf0'>الانتقال لصفحة تسجيل الدخول</a>`);
            return;
        }
        await loadProfile(user);
    } catch (e) {
        console.error(e);
        showMessage("حدث خطأ ما.");
    }
});

async function loadProfile(currentUser) {
    if (loadProfile._unsub) { loadProfile._unsub(); loadProfile._unsub = null; }

    let userSocials = [], isEditing = false, profileUid = null, savedName = "", hasDuplicate = false;
    let checkTimer, checkSeq = 0;

    const setStatus = (text = "", kind = "") => {
        if (!nameEditStatusEl) return;
        nameEditStatusEl.textContent = text;
        nameEditStatusEl.className = kind ? `name-edit-status ${kind}` : "name-edit-status";
    };

    function setupOwnerListeners() {
        if (ownerListenersSet) return;
        ownerListenersSet = true;
        editBtn.style.display = "flex";
        logoutBtn.style.display = "flex";
        bannerWrap.classList.add("owner");
        avatarWrap.classList.add("owner");
        bannerWrap.addEventListener("click", () => bannerFile.click());
        avatarWrap.addEventListener("click", () => avatarFile.click());

        displayNameInput?.addEventListener("input", () => {
            displayNameInput.value = cleanUsername(displayNameInput.value);
            clearTimeout(checkTimer);
            const parsed = parseUsername(displayNameInput.value);
            if (!parsed.ok) { setStatus(displayNameInput.value.trim() ? parsed.error : "", displayNameInput.value.trim() ? "err" : ""); return; }
            if (parsed.name === savedName && !hasDuplicate) { setStatus(); return; }
            const seq = ++checkSeq;
            setStatus("جاري التحقق...", "checking");
            checkTimer = setTimeout(async () => {
                try {
                    const taken = await isNameTaken(parsed.name, parsed.lower, profileUid || currentUser.uid);
                    if (seq === checkSeq) setStatus(taken ? "اسم المستخدم مستعمل بالفعل ✖" : "اسم المستخدم متاح ✔", taken ? "err" : "ok");
                } catch { if (seq === checkSeq) setStatus(); }
            }, 300);
        });

        bannerFile.addEventListener("change", async () => {
            const file = bannerFile.files[0];
            if (!file) return;
            if (file.size > 10 * 1024 * 1024) { alert("❌ الملف كبير جدًا (الحد الأقصى 10 ميجابايت)"); return; }
            try {
                saveAllBtn.disabled = true;
                const url = await uploadToImgBB(file, 1200, 0.75);
                await setDoc(doc(db, "users", profileUid), { banner: url }, { merge: true });
                bannerImg.src = url;
                alert("✅ تم تحديث الغلاف بنجاح!");
            } catch (e) { alert("❌ فشل الرفع: " + e.message); }
            finally { saveAllBtn.disabled = false; bannerFile.value = ""; }
        });

        avatarFile.addEventListener("change", async () => {
            const file = avatarFile.files[0];
            if (!file) return;
            if (file.size > 10 * 1024 * 1024) { alert("❌ الملف كبير جدًا (الحد الأقصى 10 ميجابايت)"); return; }
            try {
                saveAllBtn.disabled = true;
                const url = await uploadToImgBB(file, 300, 0.85);
                await updateProfile(currentUser, { photoURL: url });
                await setDoc(doc(db, "users", profileUid), { photo: url }, { merge: true });
                photoPreview.src = url;
                setCachedUser(currentUser.uid, { photo: url, name: savedName });
                alert("✅ تم تحديث الصورة الشخصية!");
            } catch (e) { alert("❌ فشل الرفع: " + e.message); }
            finally { saveAllBtn.disabled = false; avatarFile.value = ""; }
        });

        editBtn.addEventListener("click", () => {
            isEditing = !isEditing;
            edit_section.style.display = isEditing ? "block" : "none";
            editBtn.textContent = isEditing ? "✕ إغلاق" : "تعديل الملف الشخصي";
            displayNameInput.value = savedName || currentNameEl.textContent || "";
            bioInput.value = displayBioEl.textContent || "";
            setStatus();
        });

        syncPhotoBtn.addEventListener("click", async () => {
            try {
                await currentUser.reload();
                const gp = currentUser.providerData.find(p => p.providerId === "google.com");
                if (!gp?.photoURL) { alert("❌ لم يتم العثور على صورة في حساب Google."); return; }
                await updateProfile(currentUser, { photoURL: gp.photoURL });
                await setDoc(doc(db, "users", profileUid), { photo: gp.photoURL }, { merge: true });
                photoPreview.src = gp.photoURL;
                setCachedUser(currentUser.uid, { photo: gp.photoURL, name: savedName });
                alert("✅ تم المزامنة بنجاح!");
            } catch (e) { alert("❌ " + e.code); }
        });

        saveAllBtn.addEventListener("click", async () => {
            const parsed = parseUsername(displayNameInput.value);
            if (!parsed.ok) { setStatus(parsed.error, "err"); alert(parsed.error); return; }
            const newName = parsed.name, newLower = parsed.lower;
            const newBio = bioInput.value.trim().slice(0, 200);
            const changingName = newName !== savedName || hasDuplicate;

            try {
                saveAllBtn.disabled = true;
                saveAllBtn.textContent = "جاري الحفظ...";

                if (changingName) {
                    if (await isNameTaken(newName, newLower, profileUid)) {
                        setStatus("اسم المستخدم هذا مأخوذ بالفعل ✖", "err");
                        alert("اسم المستخدم هذا مأخوذ بالفعل.");
                        saveAllBtn.disabled = false;
                        saveAllBtn.textContent = "حفظ التغييرات";
                        return;
                    }
                    const oldLower = savedName.normalize("NFC").trim().toLowerCase();
                    const userDocRef = doc(db, "users", profileUid);
                    try {
                        await runTransaction(db, async tx => {
                            const newRef = doc(db, "usernames", newLower);
                            const newSnap = await tx.get(newRef);
                            if (newSnap.exists() && newSnap.data()?.uid !== profileUid) throw new Error("taken");
                            if (oldLower && oldLower !== newLower) {
                                const oldRef = doc(db, "usernames", oldLower);
                                const oldSnap = await tx.get(oldRef);
                                if (oldSnap.exists() && oldSnap.data()?.uid === profileUid) tx.delete(oldRef);
                            }
                            tx.set(newRef, { uid: profileUid, name: newName });
                            tx.set(userDocRef, { name: newName, nameLower: newLower, bio: newBio, photo: currentUser.photoURL || photoPreview.src, socials: userSocials }, { merge: true });
                        });
                    } catch (txErr) {
                        if (txErr.message === "taken") throw txErr;
                        if (txErr.code !== "permission-denied") throw txErr;
                        await setDoc(userDocRef, { name: newName, nameLower: newLower, bio: newBio, photo: currentUser.photoURL || photoPreview.src, socials: userSocials }, { merge: true });
                    }
                    await updateProfile(currentUser, { displayName: newName }).catch(() => {});
                } else {
                    await setDoc(doc(db, "users", profileUid), { bio: newBio, photo: currentUser.photoURL || photoPreview.src, socials: userSocials }, { merge: true });
                }

                setCachedUser(currentUser.uid, { name: newName, photo: currentUser.photoURL || photoPreview.src });
                alert("✅ تم حفظ التغييرات!");
                window.location.href = profileHref(newName);
            } catch (e) {
                saveAllBtn.disabled = false;
                saveAllBtn.textContent = "حفظ التغييرات";
                alert(e.message === "taken" ? "اسم المستخدم هذا مأخوذ بالفعل." : ("❌ " + (e.code || e.message)));
            }
        });

        saveSocialBtn?.addEventListener("click", async () => {
            if (!platformSelect || !socialInput) return;
            const platform = platformSelect.value, username = socialInput.value.trim().replace(/^@/, "");
            if (!username) { alert("يرجى إدخال اسم المستخدم."); return; }
            if (userSocials.find(s => s.platform === platform && s.username === username)) { alert("تم إضافة هذا الاسم مسبقاً."); return; }
            userSocials.push({ platform, username });
            socialInput.value = "";
            try { await setDoc(doc(db, "users", profileUid), { socials: userSocials }, { merge: true }); }
            catch (e) { alert("❌ فشل الحفظ: " + e.message); userSocials.pop(); }
        });

        logoutBtn?.addEventListener("click", async () => {
            logoutBtn.disabled = true;
            logoutBtn.textContent = "جاري تسجيل الخروج...";
            try {
                await signOut(auth);
                localStorage.removeItem("userData");
                window.location.replace("../");
            } catch (e) {
                alert("فشل تسجيل الخروج: " + (e.message || e.code || "خطأ غير معروف"));
                logoutBtn.disabled = false;
                logoutBtn.textContent = "تسجيل الخروج";
            }
        });
    }

    let targetUid = uidFromURL;
    if (!targetUid) {
        const matches = await findMatchingDocs(usernameFromURL);
        if (!matches.length) { showMessage("🚫 لا يوجد مستخدم بهذا الاسم."); return; }
        targetUid = matches[0].id;
        hasDuplicate = matches.length > 1;
    }

    loadProfile._unsub = onSnapshot(doc(db, "users", targetUid), async userSnap => {
        if (!userSnap.exists()) { showMessage("🚫 لا يوجد مستخدم بهذا الاسم."); return; }
        const data = userSnap.data();
        const isOwner = !!(currentUser && currentUser.uid === userSnap.id);
        profileUid = userSnap.id;
        savedName = data.name || "";

        if (uidFromURL && savedName && isOwner) {
            hasDuplicate = (await findMatchingDocs(savedName).catch(() => [])).some(d => d.id !== profileUid);
        }
        if (!isEditing) userSocials = normSocials(data.socials);

        document.title = savedName ? `${savedName} | 0xdya` : "0xdya | البروفايل";
        currentNameEl.textContent = savedName;
        handleEl.textContent = `@${savedName}`;
        displayBioEl.textContent = data.bio || "";
        if (duplicateNoticeEl) {
            duplicateNoticeEl.style.display = isOwner && hasDuplicate ? "block" : "none";
            if (isOwner && hasDuplicate) duplicateNoticeEl.textContent = "⚠️ يوجد حساب آخر مسجل بنفس الاسم. يرجى الضغط على «تعديل الملف الشخصي» واختيار اسم مستخدم فريد.";
        }
        if (data.banner) bannerImg.src = data.banner;
        photoPreview.src = isOwner ? (currentUser.photoURL || data.photo || "../img/user.jpg") : (data.photo || "../img/user.jpg");

        showProfile();
        roleIconsEl.innerHTML = getRoleBadges(data);

        if (data.lastLogin?.toDate) {
            const lastLogin = data.lastLogin.toDate();
            const diff = Math.floor((Date.now() - lastLogin) / 1000);
            statusEl.className = diff < 300 ? "online" : "";
            statusText.textContent = diff < 300 ? "نشط الآن" : `آخر ظهور ${timeAr().getTimeAr(lastLogin, timeAr().format.iso8601)}`;
        }
        const created = data.createdAt?.toDate?.();
        if (created) statJoined.innerHTML = `<ion-icon name="calendar-outline"></ion-icon><span>انضم في <span class="val">${MONTHS[created.getMonth()]} ${created.getFullYear()}</span></span>`;
        statComments.innerHTML = `<ion-icon name="chatbubble-outline"></ion-icon><a href="../comments/" style="color:inherit;text-decoration:none">التعليقات: <span class="val">${data.commentCount ?? 0}</span></a>`;

        if (isOwner) setupOwnerListeners();
    });
}
