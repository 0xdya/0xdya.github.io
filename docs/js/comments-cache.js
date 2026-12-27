(function () {
    const CACHE_KEY = "comments_cache_v2";
    try { localStorage.removeItem("comments_cache_v1"); } catch {}
    const USER_REFRESH_TTL = 10 * 60 * 1000;
    const DEFAULT_AVATAR = "https://0xdya.vercel.app/img/user.jpg";
    const DEFAULT_USER = {
        name: "user",
        photo: DEFAULT_AVATAR,
        role: null,
        verified: false
    };

    const VERIFIED_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M10.007 2.10377C8.60544 1.65006 7.08181 2.28116 6.41156 3.59306L5.60578 5.17023C5.51004 5.35763 5.35763 5.51004 5.17023 5.60578L3.59306 6.41156C2.28116 7.08181 1.65006 8.60544 2.10377 10.007L2.64923 11.692C2.71404 11.8922 2.71404 12.1078 2.64923 12.308L2.10377 13.993C1.65006 15.3946 2.28116 16.9182 3.59306 17.5885L5.17023 18.3942C5.35763 18.49 5.51004 18.6424 5.60578 18.8298L6.41156 20.407C7.08181 21.7189 8.60544 22.35 10.007 21.8963L11.692 21.3508C11.8922 21.286 12.1078 21.286 12.308 21.3508L13.993 21.8963C15.3946 22.35 16.9182 21.7189 17.5885 20.407L18.3942 18.8298C18.49 18.6424 18.6424 18.49 18.8298 18.3942L20.407 17.5885C21.7189 16.9182 22.35 15.3946 21.8963 13.993L21.3508 12.308C21.286 11.8922 21.286 11.8922 21.3508 11.692L21.8963 10.007C22.35 8.60544 21.7189 7.08181 20.407 6.41156L18.8298 5.60578C18.6424 5.51004 18.49 5.35763 18.3942 5.17023L17.5885 3.59306C16.9182 2.28116 15.3946 1.65006 13.993 2.10377L12.308 2.64923C12.1078 2.71403 11.8922 2.71404 11.692 2.64923L10.007 2.10377ZM6.75977 11.7573L8.17399 10.343L11.0024 13.1715L16.6593 7.51465L18.0735 8.92886L11.0024 15.9999L6.75977 11.7573Z"></path></svg>`;

    function toMillis(ts) {
        if (!ts) return null;
        if (typeof ts.toMillis === "function") return ts.toMillis();
        if (typeof ts.seconds === "number") return ts.seconds * 1000 + Math.floor((ts.nanoseconds || 0) / 1e6);
        if (typeof ts === "number" && Number.isFinite(ts)) return ts;
        const d = new Date(ts);
        return Number.isNaN(d.getTime()) ? null : d.getTime();
    }

    function formatDate(dateValue) {
        if (!dateValue) return "الآن";
        const diffSeconds = Math.floor(Math.abs(Date.now() - new Date(dateValue)) / 1000);
        if (diffSeconds < 60) return "الآن";

        const intervals = { year: 31536000, month: 2592000, week: 604800, day: 86400, hour: 3600, minute: 60 };
        const units = {
            year: ["سنة", "سنتين", "سنوات", "سنة"],
            month: ["شهر", "شهرين", "أشهر", "شهراً"],
            week: ["أسبوع", "أسبوعين", "أسابيع", "أسبوعاً"],
            day: ["يوم", "يومين", "أيام", "يوماً"],
            hour: ["ساعة", "ساعتين", "ساعات", "ساعة"],
            minute: ["دقيقة", "دقيقتين", "دقائق", "دقيقة"]
        };
        for (const [unit, value] of Object.entries(intervals)) {
            const count = Math.floor(diffSeconds / value);
            if (count >= 1) {
                if (count === 1) return `منذ ${units[unit][0]}`;
                if (count === 2) return `منذ ${units[unit][1]}`;
                if (count <= 10) return `منذ ${count} ${units[unit][2]}`;
                return `منذ ${count} ${units[unit][3]}`;
            }
        }
        return "الآن";
    }

    function getRoleIcon(role) {
        if (role === "owner") return `<img src="../badges/server-owner.svg" class="badge-owner">`;
        if (role === "dev") return `<ion-icon name="code-slash-outline" style="color:violet;font-size:14px;"></ion-icon>`;
        return "";
    }

    function escapeHtml(text = "") {
        const div = document.createElement("div");
        div.textContent = text;
        let safeHtml = div.innerHTML;

        const hasArabic = /[\u0600-\u06FF]/;
        const isArabicComment = hasArabic.test(text);

        if (isArabicComment) {
            safeHtml = safeHtml.replace(/\.{3}/g, '<span style="display: inline-block; direction: ltr; letter-spacing: 1px; margin: 0 2px;">...</span>');
            safeHtml = safeHtml.replace(/\.{2}/g, '<span style="display: inline-block; direction: ltr; letter-spacing: 1px; margin: 0 2px;">..</span>');

            const emojiRegex = /(\p{Emoji_Presentation}|\p{Extended_Pictographic})/gu;
            safeHtml = safeHtml.replace(emojiRegex, '<span style="font-family: system-ui, -apple-system, sans-serif; display: inline-block; vertical-align: middle; margin: 0 1px; direction: ltr;">$1</span>');

            return `<span style="font-family: 'Vazirmatn', sans-serif !important; direction: rtl; display: block; white-space: pre-wrap; overflow-wrap: break-word;">${safeHtml}</span>`;
        }
        return `<span style="font-family: 'JetBrains Mono', monospace !important; direction: ltr; display: block; font-size: var(--text-sm); white-space: pre-wrap; overflow-wrap: break-word;">${safeHtml}</span>`;
    }

    function escapeHtmlAttr(str = "") {
        return String(str)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function hasDuplicateName(name, uid, usersMapOrObj) {
        if (!name || !uid || !usersMapOrObj) return false;
        const targetKey = String(name).normalize("NFC").trim().toLowerCase();
        if (!targetKey) return false;

        const entries = usersMapOrObj instanceof Map
            ? usersMapOrObj.entries()
            : Object.entries(usersMapOrObj);

        for (const [otherUid, otherData] of entries) {
            if (!otherUid || otherUid === uid) continue;
            const otherKey = String(otherData?.name || "").normalize("NFC").trim().toLowerCase();
            if (otherKey === targetKey) return true;
        }
        return false;
    }

    function buildProfileHref(name, uid, usersMapOrObj) {
        const encodedName = encodeURIComponent(name || "user").replace(/'/g, "%27");
        const base = `https://0xdya.vercel.app/@${encodedName}`;
        if (uid && hasDuplicateName(name, uid, usersMapOrObj)) {
            return `${base}?uid=${encodeURIComponent(uid)}`;
        }
        return base;
    }

    function sortComments(a, b) {
        const aPinned = !!a.pinned;
        const bPinned = !!b.pinned;
        if (aPinned !== bPinned) return bPinned - aPinned;
        return (b.timestampMs || 0) - (a.timestampMs || 0);
    }

    function readCache() {
        try {
            const raw = localStorage.getItem(CACHE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.comments) || typeof parsed.users !== "object" || !parsed.users) {
                return null;
            }
            return parsed;
        } catch {
            return null;
        }
    }

    function writeCache(usersObj, commentsArr) {
        try {
            const sanitizedUsers = {};
            if (usersObj && typeof usersObj === "object") {
                for (const [uid, u] of Object.entries(usersObj)) {
                    sanitizedUsers[uid] = {
                        photo: u?.photo || DEFAULT_AVATAR,
                        role: u?.role || null,
                        verified: Boolean(u?.verified)
                    };
                }
            }
            localStorage.setItem(CACHE_KEY, JSON.stringify({
                version: 1,
                updatedAt: Date.now(),
                users: sanitizedUsers,
                comments: commentsArr
            }));
        } catch {
            // Ignore storage quota or private mode errors gracefully
        }
    }

    function createReplyElement(commentId, reply, userData, options = {}) {
        const u = userData || DEFAULT_USER;
        const currentUser = options.currentUser || null;
        const currentUserData = options.currentUserData || null;
        const isOwner = Boolean(currentUser && (currentUser.uid === reply.uid || currentUserData?.role === "owner"));

        const isBootstrap = Boolean(options.isBootstrap);
        const timeStr = formatDate(reply.timestampMs);
        const displayName = isBootstrap ? "..." : (u.name || "user");
        const safeName = escapeHtmlAttr(displayName);
        const safePhoto = escapeHtmlAttr(u.photo || DEFAULT_AVATAR);
        const profileHref = isBootstrap ? "#" : escapeHtmlAttr(buildProfileHref(u.name || "user", reply.uid, options.usersMapOrObj));
        const safeReplyId = escapeHtmlAttr(reply.id);
        const safeCommentId = escapeHtmlAttr(commentId);
        const safeUid = escapeHtmlAttr(reply.uid || "");

        const card = document.createElement("div");
        card.className = "reply-card";
        card.dataset.rid = reply.id;
        card.dataset.uid = reply.uid || "";
        card.style.display = "flex";
        card.innerHTML = `
            <a class="reply-author-link" href="${profileHref}" target="_blank" style="flex-shrink:0;">
                <img class="reply-author-img" src="${safePhoto}" alt="${safeName}"
                     style="width:30px;height:30px;border-radius:50%;object-fit:cover;border:1px solid var(--border);margin-top:2px;">
            </a>
            <div style="flex:1;min-width:0;">
                <div class="reply-bubble">
                    <div class="reply-author" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        <a class="reply-author-name" href="${profileHref}" target="_blank"
                            style="color:inherit;text-decoration:none;font-weight:600;font-size:.825rem;">${safeName}</a>
                        <span class="reply-author-badges" style="display:contents;">${u.verified ? VERIFIED_SVG : ""}${getRoleIcon(u.role)}</span>
                        <span class="reply-time" style="opacity:.6;font-size:.7rem;">· ${timeStr}</span>
                    </div>
                    <div class="reply-text">${escapeHtml(reply.text)}</div>
                </div>
                <div class="reply-meta">
                    <button class="delete-reply-btn" data-rid="${safeReplyId}" data-cid="${safeCommentId}" data-uid="${safeUid}" style="${isOwner ? "" : "display:none"}">حذف</button>
                </div>
            </div>`;
        return card;
    }

    function createCommentElement(comment, userData, usersMapOrObj, options = {}) {
        const u = userData || DEFAULT_USER;
        const currentUser = options.currentUser || null;
        const currentUserData = options.currentUserData || null;
        const isOwner = Boolean(currentUser && (currentUser.uid === comment.uid || currentUserData?.role === "owner"));

        const isBootstrap = Boolean(options.isBootstrap);
        const timeStr = formatDate(comment.timestampMs);
        const displayName = isBootstrap ? "..." : (u.name || "user");
        const safeName = escapeHtmlAttr(displayName);
        const safePhoto = escapeHtmlAttr(u.photo || DEFAULT_AVATAR);
        const profileHref = isBootstrap ? "#" : escapeHtmlAttr(buildProfileHref(u.name || "user", comment.uid, usersMapOrObj));
        const safeCommentId = escapeHtmlAttr(comment.id);
        const safeViewerAvatar = escapeHtmlAttr(currentUser?.photoURL || DEFAULT_AVATAR);

        const wrap = document.createElement("div");
        wrap.id = `comment-wrap-${comment.id}`;
        wrap.className = "comment-tst";
        wrap.dataset.id = comment.id;
        wrap.dataset.uid = comment.uid || "";

        wrap.innerHTML = `
        <div class="comment-card" id="comment-${safeCommentId}">
            <div class="comment-avatar">
                <a class="comment-author-link" href="${profileHref}" target="_blank">
                    <img class="comment-author-img" src="${safePhoto}" alt="${safeName}">
                </a>
            </div>
            <div class="comment-body">
                <div class="comment-bubble ${comment.pinned ? "pinned" : ""}">
                    <div class="bubble-author" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        <a class="comment-author-name" href="${profileHref}" target="_blank"
                           style="color:inherit;font-weight:600;">${safeName}</a>
                        <span class="comment-author-badges" style="display:contents;">${u.verified ? VERIFIED_SVG : ""}${getRoleIcon(u.role)}</span>
                        <span class="comment-time" style="opacity:.6;font-size:.75rem;">٠ ${timeStr}</span>
                        ${comment.pinned ? `<div class="pin-badge">(مثبت)</div>` : ""}
                    </div>
                    <div class="bubble-text">
                        <div class="comment-text-content">${escapeHtml(comment.text)}</div>
                        <div class="comment-meta" style="${currentUser ? "" : "display:none"}">
                            <button class="meta-action reply-toggle-btn" data-id="${safeCommentId}">رد</button>
                            <button class="meta-action delete" data-id="${safeCommentId}" style="${isOwner ? "" : "display:none"}">حذف</button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
        <div class="reply-form-wrap" id="reply-form-${safeCommentId}">
            <img class="reply-form-avatar" src="${safeViewerAvatar}" alt="">
            <div class="reply-input-row">
                <textarea placeholder="اكتب الرد ..." class="reply-input" rows="1"></textarea>
                <button class="reply-submit-btn" data-id="${safeCommentId}">ارسال</button>
            </div>
        </div>
        <div class="replies-section" id="replies-${safeCommentId}"></div>  <hr>`;

        if (Array.isArray(comment.replies) && comment.replies.length > 0) {
            const repliesDiv = wrap.querySelector(`#replies-${CSS.escape(comment.id)}`);
            if (repliesDiv) {
                const frag = document.createDocumentFragment();
                const replyOptions = { ...options, usersMapOrObj };
                for (const reply of comment.replies) {
                    const replyUser = usersMapOrObj instanceof Map
                        ? (usersMapOrObj.get(reply.uid) || DEFAULT_USER)
                        : (usersMapOrObj?.[reply.uid] || DEFAULT_USER);
                    frag.appendChild(createReplyElement(comment.id, reply, replyUser, replyOptions));
                }
                repliesDiv.appendChild(frag);
            }
        }

        return wrap;
    }

    function animateIn(elements, delay = 0) {
        if (!elements || elements.length === 0) return;
        elements.forEach((el, i) => {
            el.style.transition = "opacity .4s ease-out, transform .4s ease-out";
            el.style.opacity = "0";
            el.style.transform = "translateY(30px)";

            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    setTimeout(() => {
                        el.style.opacity = "1";
                        el.style.transform = "translateY(0)";
                    }, delay + i * 80);
                });
            });
        });
    }

    function bootstrapFromCache() {
        const commentsList = document.getElementById("commentsList");
        const commentsLabel = document.getElementById("commentsLabel");
        if (!commentsList) return;

        const cache = readCache();
        if (!cache) return;

        const sorted = [...cache.comments].sort(sortComments);
        const frag = document.createDocumentFragment();
        const animatedElements = [];
        for (const comment of sorted) {
            const userData = cache.users[comment.uid] || DEFAULT_USER;
            const el = createCommentElement(comment, userData, cache.users, { isBootstrap: true });
            animatedElements.push(el);
            frag.appendChild(el);
        }

        commentsList.replaceChildren(frag);
        animateIn(animatedElements, 0);
        if (commentsLabel) {
            commentsLabel.style.display = sorted.length > 0 ? "block" : "none";
        }
        window.__commentsBootstrapped = { cache, sorted };
    }

    window.CommentsCache = {
        CACHE_KEY,
        USER_REFRESH_TTL,
        DEFAULT_AVATAR,
        DEFAULT_USER,
        VERIFIED_SVG,
        toMillis,
        formatDate,
        getRoleIcon,
        escapeHtml,
        escapeHtmlAttr,
        buildProfileHref,
        sortComments,
        readCache,
        writeCache,
        createReplyElement,
        createCommentElement,
        animateIn
    };

    bootstrapFromCache();
})();
