import { auth, db } from "./firebase.js";
import {
    collection, query, where, getDocs,
    doc, getDoc, setDoc, onSnapshot
} from "https://www.gstatic.com/firebasejs/11.9.1/firebase-firestore.js";
import {
    onAuthStateChanged, signOut, updateProfile
} from "https://www.gstatic.com/firebasejs/11.9.1/firebase-auth.js";
import timeAr from "https://cdn.jsdelivr.net/npm/time-ar@2.1.0/+esm";

const MONTHS = [
    "يناير", "فبراير", "مارس", "أبريل", "ماي", "جوان",
    "جويلية", "أوت", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"
];

const path = window.location.pathname;
let usernameFromURL = "profile";
if (path.includes("/@")) {
    usernameFromURL = decodeURIComponent(path.split("/@")[1]).split("/")[0];
} else {
    usernameFromURL = new URLSearchParams(window.location.search).get("user") || "profile";
}

const $ = id => document.getElementById(id);
const loadingEl = $("loading");
const profileEl = $("profileContainer");
const msgBox = $("msgBox");
const currentNameEl = $("currentName");
const roleIconsEl = $("roleIcons");
const handleEl = $("handleEl");
const photoPreview = $("photoPreview");
const bannerImg = $("bannerImg");
const bannerWrap = $("bannerWrap");
const avatarWrap = $("avatarWrap");
const displayBioEl = $("displayBioInput");
const statusEl = $("statusEl");
const statusText = $("statusText");
const statJoined = $("statJoined");
const statComments = $("statComments");
const editBtn = $("editBtn");
const logoutBtn = $("logoutBtn");
const edit_section = $("edit_section");
const displayNameInput = $("displayNameInput");
const bioInput = $("bioInput");
const saveAllBtn = $("saveAllBtn");
const syncPhotoBtn = $("syncPhotoBtn");
const platformSelect = $("platformSelect");
const socialInput = $("socialUsernameInput");
const saveSocialBtn = $("saveSocialBtn");
// const socialLinksDiv = $("socialLinks");
const bannerFile = $("bannerFileInput");
const avatarFile = $("avatarFileInput");
const uploadBarWrap = $("uploadBarWrap");
const uploadBar = $("uploadBar");

const showMessage = msg => {
    loadingEl.style.display = "none";
    msgBox.style.display = "block";
    msgBox.innerHTML = msg;
};
const showProfile = () => {
    loadingEl.style.display = "none";
    profileEl.style.display = "block";
};
const normSocials = raw => {
    if (Array.isArray(raw)) return raw;
    if (raw && typeof raw === "object")
        return Object.entries(raw).filter(([, v]) => v).map(([p, u]) => ({ platform: p, username: u }));
    return [];
};
const socialURL = (p, u) => ({
    twitter: `https://x.com/${u}`, x: `https://x.com/${u}`,
    github: `https://github.com/${u}`, linkedin: `https://linkedin.com/in/${u}`,
    facebook: `https://facebook.com/${u}`, instagram: `https://instagram.com/${u}`,
    youtube: `https://youtube.com/@${u}`, email: `mailto:${u}`
}[p] || "#");
const socialIcon = p => ({
    twitter: "logo-twitter", x: "logo-twitter", github: "logo-github",
    linkedin: "logo-linkedin", facebook: "logo-facebook",
    instagram: "logo-instagram", youtube: "logo-youtube", email: "mail-outline"
}[p] || "link-outline");

function getRoleBadges(data) {
    let html = "";
    if (data.verified)
        html += `<img src="https://0xdya.vercel.app/badges/verf.svg" class="role-badge">`;
    if (data.role === "owner")
        html += `<img src="https://0xdya.vercel.app/badges/server-owner.svg" class="role-badge">`;
    if (data.role === "QA-tester")
        html += `<img src="https://0xdya.vercel.app/badges/bug-hunter-lv1.svg" class="role-badge">`;
    return html;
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

function applyNavUI(photo, name) {
    const c = $("userPhotoContainer");
    if (!c) return;
    c.innerHTML = (name || photo)
        ? `<a class="user_photo_href nav-item" href="/@${encodeURIComponent(name || '')}">
             <img src="${photo || '../img/user.jpg'}">
           </a>`
        : `<a href="../login/" class="nav-item">
             <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
               <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>
             </svg><span class="nav-text">الحساب</span>
           </a>`;
}

try {
    const _c = localStorage.getItem("userData");
    if (_c) { const d = JSON.parse(_c); applyNavUI(d.photo, d.name); }
} catch (_) { }

displayNameInput?.addEventListener("input", () => {
    displayNameInput.value = displayNameInput.value
        .replace(/\s+/g, "_")
        .replace(/[^\u0621-\u064A\u0660-\u0669a-zA-Z0-9_]/g, "");
});

let ownerListenersSet = false;

onAuthStateChanged(auth, async user => {
    applyNavUI(user?.photoURL, user?.displayName);
    try {
        if (!user && usernameFromURL === "profile") {
            showMessage(`يجب <a href='../login/' style='color:#1d9bf0'>تسجيل الدخول</a> أولًا.`);
            return;
        }
        if (user && usernameFromURL === "profile") {
            const snap = await getDoc(doc(db, "users", user.uid));
            if (snap.exists() && snap.data().name) {
                window.location.replace(`/@${encodeURIComponent(snap.data().name)}`);
                return;
            }
            showMessage(`لم يتم إعداد الملف الشخصي بعد. <a href='../login/' style='color:#1d9bf0'>الانتقال لصفحة تسجيل الدخول</a>`);
            return;
        }
        loadProfile(user);
    } catch (e) {
        console.error(e);
        showMessage("حدث خطأ ما.");
    }
});

function loadProfile(currentUser) {
    if (loadProfile._unsub) { loadProfile._unsub(); loadProfile._unsub = null; }

    let userSocials = [];
    let isEditing = false;
    let profileUid = null;

    function renderSocials() {
        // Reserved for social links rendering
    }

    function setupOwnerListeners() {
        if (ownerListenersSet) return;
        ownerListenersSet = true;

        editBtn.style.display = "flex";
        logoutBtn.style.display = "flex";
        bannerWrap.classList.add("owner");
        avatarWrap.classList.add("owner");

        bannerWrap.addEventListener("click", () => bannerFile.click());
        avatarWrap.addEventListener("click", () => avatarFile.click());

        bannerFile.addEventListener("change", async () => {
            const file = bannerFile.files[0];
            if (!file) return;
            if (file.size > 10 * 1024 * 1024) { alert("❌ الملف كبير جدًا (الحد الأقصى 10 ميجابايت)"); return; }
            try {
                saveAllBtn.disabled = true;
                const url = await uploadToImgBB(file, 1200, 0.75);
                await setDoc(doc(db, "users", profileUid), { banner: url }, { merge: true });
                bannerImg.src = url;
                saveAllBtn.disabled = false;
                alert("✅ تم تحديث الغلاف بنجاح!");
            } catch (e) {
                saveAllBtn.disabled = false;
                alert("❌ فشل الرفع: " + e.message);
            } finally { bannerFile.value = ""; }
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
                saveAllBtn.disabled = false;
                alert("✅ تم تحديث الصورة الشخصية!");
            } catch (e) {
                saveAllBtn.disabled = false;
                alert("❌ فشل الرفع: " + e.message);
            } finally { avatarFile.value = ""; }
        });

        editBtn.addEventListener("click", () => {
            isEditing = !isEditing;
            edit_section.style.display = isEditing ? "block" : "none";
            editBtn.textContent = isEditing ? "✕ إغلاق" : "تعديل الملف الشخصي";
            displayNameInput.value = currentNameEl.textContent || "";
            bioInput.value = displayBioEl.textContent || "";
            renderSocials();
        });

        syncPhotoBtn.addEventListener("click", async () => {
            try {
                await currentUser.reload();
                const gp = currentUser.providerData.find(p => p.providerId === "google.com");
                if (!gp?.photoURL) { alert("❌ لم يتم العثور على صورة في حساب Google."); return; }
                await updateProfile(currentUser, { photoURL: gp.photoURL });
                await setDoc(doc(db, "users", profileUid), { photo: gp.photoURL }, { merge: true });
                photoPreview.src = gp.photoURL;
                alert("✅ تم المزامنة بنجاح!");
            } catch (e) { alert("❌ " + e.code); }
        });

        saveAllBtn.addEventListener("click", async () => {
            const newName = displayNameInput.value.trim();
            const newBio = bioInput.value.trim().slice(0, 200);
            if (!newName) { alert("لا يمكن أن يكون اسم المستخدم فارغًا."); return; }

            if (newName !== currentNameEl.textContent) {
                const chk = await getDocs(query(collection(db, "users"), where("name", "==", newName)));
                if (!chk.empty && chk.docs[0].id !== currentUser.uid) {
                    alert("اسم المستخدم هذا مأخوذ بالفعل."); return;
                }
            }
            try {
                saveAllBtn.disabled = true;
                saveAllBtn.textContent = "جاري الحفظ...";
                await updateProfile(currentUser, { displayName: newName });
                await setDoc(doc(db, "users", profileUid), {
                    name: newName,
                    bio: newBio,
                    photo: currentUser.photoURL,
                    socials: userSocials
                }, { merge: true });
                alert("✅ تم حفظ التغييرات!");
                window.location.href = `/@${encodeURIComponent(newName)}`;
            } catch (e) {
                saveAllBtn.disabled = false;
                saveAllBtn.textContent = "حفظ التغييرات";
                alert("❌ " + e.code);
            }
        });

        saveSocialBtn?.addEventListener("click", async () => {
            if (!platformSelect || !socialInput) return;
            const platform = platformSelect.value;
            const username = socialInput.value.trim().replace(/^@/, "");
            if (!username) { alert("يرجى إدخال اسم المستخدم."); return; }
            if (userSocials.find(s => s.platform === platform && s.username === username)) {
                alert("تم إضافة هذا الاسم مسبقاً."); return;
            }
            userSocials.push({ platform, username });
            renderSocials();
            socialInput.value = "";
            try {
                await setDoc(doc(db, "users", profileUid), { socials: userSocials }, { merge: true });
            } catch (e) {
                alert("❌ فشل الحفظ: " + e.message);
                userSocials.pop();
                renderSocials();
            }
        });

        logoutBtn?.addEventListener("click", async () => {
            logoutBtn.disabled = true;
            logoutBtn.textContent = "جاري تسجيل الخروج...";
            try {
                await signOut(auth);
                localStorage.removeItem("userData");
                window.location.replace("../");
            } catch (e) {
                console.error("فشل تسجيل الخروج:", e);
                alert("فشل تسجيل الخروج: " + (e.message || e.code || "خطأ غير معروف"));
                logoutBtn.disabled = false;
                logoutBtn.textContent = "تسجيل الخروج";
            }
        });
    }

    const q = query(collection(db, "users"), where("name", "==", usernameFromURL));
    loadProfile._unsub = onSnapshot(q, qs => {
        if (qs.empty) { showMessage("🚫 لا يوجد مستخدم بهذا الاسم."); return; }

        const userDoc = qs.docs[0];
        const data = userDoc.data();
        const uid = userDoc.id;
        const isOwner = !!(currentUser && currentUser.uid === uid);

        profileUid = uid;

        if (!isEditing) {
            userSocials = normSocials(data.socials);
        }

        currentNameEl.textContent = data.name || "";
        handleEl.textContent = `@${data.name || ""}`;
        displayBioEl.textContent = data.bio || "";

        if (data.banner) bannerImg.src = data.banner;
        photoPreview.src = isOwner
            ? (currentUser.photoURL || data.photo || "../img/user.jpg")
            : (data.photo || "../img/user.jpg");

        showProfile();
        roleIconsEl.innerHTML = getRoleBadges(data);

        if (data.lastLogin?.toDate) {
            const lastLogin = data.lastLogin.toDate();
            const diff = Math.floor((Date.now() - lastLogin) / 1000);
            statusEl.className = diff < 300 ? "online" : "";
            if (diff < 300) {
                statusText.textContent = "نشط الآن";
            } else {
                const time = timeAr();
                statusText.textContent = `آخر ظهور ${time.getTimeAr(lastLogin, time.format.iso8601)}`;
            }
        }

        const created = data.createdAt?.toDate?.();
        if (created) {
            statJoined.innerHTML = `
                <ion-icon name="calendar-outline"></ion-icon>
                <span>انضم في <span class="val">${MONTHS[created.getMonth()]} ${created.getFullYear()}</span></span>`;
        }

        statComments.innerHTML = `
            <ion-icon name="chatbubble-outline"></ion-icon>
            <a href="../comments/" style="color:inherit;text-decoration:none">
                التعليقات: <span class="val">${data.commentCount ?? 0}</span>
            </a>`;

        renderSocials();

        if (!isOwner) return;
        setupOwnerListeners();
    });
}