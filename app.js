/* ==========================================================================
   Absen Nangorian — Application Logic
   Preserves existing Google Apps Script API contract & PIN roles while
   upgrading UX with live camera, GPS geofence validation, XLSX/CSV export,
   dark mode, custom modals, and responsive toast notifications.
   ========================================================================== */

const SCRIPT_URL = "https://script.google.com/macros/s/AKfycbz6ZmTAZf2k1SxZ_HaJkyoKWcg4Drd1M-xITITTr7aVCUHuOlRZ8bHugb-jpwZZcOap_Q/exec";

// PIN Keamanan Default (dipertahankan sesuai repositori awal)
const PIN_SUPERIOR = "1234";
const PIN_ADMIN = "8888";

// Batas Maksimal Keterlambatan Shift (HH:MM)
const SHIFT_LIMIT = {
    "Pagi": "09:00",
    "Middle": "11:15",
    "Siang": "14:00"
};

const STORAGE_KEYS = {
    THEME: "nangorian_theme",
    GEOFENCE: "nangorian_geofence_map",
    STRICT_GEO: "nangorian_strict_geofence",
    RECENT: "nangorian_recent_absen"
};

// State
let isSuperiorAuthenticated = false;
let isAdminAuthenticated = false;
let isMasterDataLoaded = false;
let isMonitoringLoaded = false;
let pendingPinTargetTab = null;

let karyawanMap = {};
let tokoList = [];
let rawMonitoringData = [];
let currentFilteredUserList = [];
let currentFilteredRawLogs = [];

let currentFotoBase64 = "";
let userGeoLocation = "";
let userGeoCoords = null; // { lat, lng, accuracy, updatedAt }
let geoStatus = "loading"; // loading | ready | error

let activeMediaStream = null;
let currentCameraFacing = "user";
let clockTimerId = null;

/* ==========================================================================
   Initialization
   ========================================================================== */

window.addEventListener("DOMContentLoaded", () => {
    syncThemeUI();
    initDefaultDates();
    startLiveClock();
    renderRecentActivity();
    loadStrictGeofenceUI();
    fetchMasterData();
    getGeoLocation();
    updateRoleLockIndicators();
    updateSubmitButtonLabel();

    // Tutup dropdown pencarian karyawan saat klik di luar
    document.addEventListener("click", (event) => {
        const searchInput = document.getElementById("searchKaryawanInput");
        const dropdownList = document.getElementById("karyawanDropdownList");
        if (searchInput && dropdownList && !dropdownList.contains(event.target) && event.target !== searchInput) {
            dropdownList.classList.remove("open");
        }
    });

    // Tutup modal dengan tombol Escape
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
            closePinModal();
            closeModal();
        }
    });

    // Matikan stream kamera saat halaman ditutup / berpindah background
    window.addEventListener("beforeunload", stopLiveCamera);
    document.addEventListener("visibilitychange", () => {
        if (document.hidden && activeMediaStream) {
            stopLiveCamera();
        }
    });
});

function initDefaultDates() {
    const todayStr = toLocalDateKey(new Date());
    const startEl = document.getElementById("filterTanggalStart");
    const endEl = document.getElementById("filterTanggalEnd");
    const adminStart = document.getElementById("adminExportStart");
    const adminEnd = document.getElementById("adminExportEnd");

    if (startEl) startEl.value = todayStr;
    if (endEl) endEl.value = todayStr;

    // Default rentang ekspor admin: awal bulan s/d hari ini
    const now = new Date();
    const firstOfMonth = toLocalDateKey(new Date(now.getFullYear(), now.getMonth(), 1));
    if (adminStart) adminStart.value = firstOfMonth;
    if (adminEnd) adminEnd.value = todayStr;
}

/* ==========================================================================
   Theme (Light / Dark Mode)
   ========================================================================== */

function toggleTheme() {
    const current = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
    const next = current === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try {
        localStorage.setItem(STORAGE_KEYS.THEME, next);
    } catch (e) {}
    syncThemeUI();
    showToast("info", next === "dark" ? "Mode Gelap aktif" : "Mode Terang aktif", "", 2000);
}

function syncThemeUI() {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    const meta = document.getElementById("metaThemeColor");
    if (meta) meta.setAttribute("content", isDark ? "#0b1120" : "#2563eb");

    document.querySelectorAll(".theme-icon-moon").forEach((el) => el.classList.toggle("hidden", isDark));
    document.querySelectorAll(".theme-icon-sun").forEach((el) => el.classList.toggle("hidden", !isDark));

    const label = document.getElementById("themeToggleLabel");
    if (label) label.textContent = isDark ? "Mode Terang" : "Mode Gelap";
}

/* ==========================================================================
   Live Clock
   ========================================================================== */

function startLiveClock() {
    const update = () => {
        const now = new Date();
        const hh = String(now.getHours()).padStart(2, "0");
        const mm = String(now.getMinutes()).padStart(2, "0");
        const ss = String(now.getSeconds()).padStart(2, "0");
        const timeShort = `${hh}:${mm}`;
        const timeFull = `${hh}:${mm}:${ss}`;

        const dateFormatted = now.toLocaleDateString("id-ID", {
            weekday: "long",
            day: "numeric",
            month: "long",
            year: "numeric"
        });

        const tzShort = detectTimezoneLabel(now);

        setText("heroClockTime", timeShort);
        setText("heroClockZone", tzShort);
        setText("heroClockDate", dateFormatted);
        setText("sidebarClockTime", timeFull);
        setText("sidebarClockDate", dateFormatted);
        setText("cameraOverlayTime", timeFull);
    };

    update();
    if (clockTimerId) clearInterval(clockTimerId);
    clockTimerId = setInterval(update, 1000);
}

function detectTimezoneLabel(date) {
    const offsetHours = -date.getTimezoneOffset() / 60;
    if (offsetHours === 7) return "WIB";
    if (offsetHours === 8) return "WITA";
    if (offsetHours === 9) return "WIT";
    return `GMT${offsetHours >= 0 ? "+" : ""}${offsetHours}`;
}

/* ==========================================================================
   Navigation & Custom PIN Auth Modal
   ========================================================================== */

function switchTab(tabName) {
    if (tabName === "superior" && !isSuperiorAuthenticated) {
        openPinModal("superior");
        return;
    }

    if (tabName === "admin" && !isAdminAuthenticated) {
        openPinModal("admin");
        return;
    }

    if (tabName !== "absen" && activeMediaStream) {
        stopLiveCamera();
    }

    document.querySelectorAll(".tab-content").forEach((el) => el.classList.remove("active"));
    const targetSection = document.getElementById(`tab-${tabName}`);
    if (targetSection) targetSection.classList.add("active");

    document.querySelectorAll("[data-tab]").forEach((btn) => {
        btn.classList.toggle("active", btn.getAttribute("data-tab") === tabName);
    });

    if (tabName === "superior") {
        fetchMonitoringData();
    } else if (tabName === "admin") {
        renderGeofenceTable();
    }

    window.scrollTo({ top: 0, behavior: "smooth" });
}

function openPinModal(role) {
    pendingPinTargetTab = role;
    const modal = document.getElementById("pinModal");
    const input = document.getElementById("pinModalInput");
    const errorEl = document.getElementById("pinModalError");
    const titleEl = document.getElementById("pinModalTitle");
    const subEl = document.getElementById("pinModalSubtitle");

    if (role === "superior") {
        titleEl.textContent = "Akses Monitoring Superior";
        subEl.textContent = "Masukkan PIN Superior untuk memantau kehadiran tim.";
    } else {
        titleEl.textContent = "Akses Panel Admin";
        subEl.textContent = "Masukkan PIN Admin untuk mengelola sistem & master data.";
    }

    input.type = "password";
    input.value = "";
    errorEl.textContent = "";
    modal.classList.add("open");

    setTimeout(() => input.focus(), 100);
}

function closePinModal() {
    const modal = document.getElementById("pinModal");
    if (modal) modal.classList.remove("open");
    pendingPinTargetTab = null;
}

function togglePinVisibility() {
    const input = document.getElementById("pinModalInput");
    if (!input) return;
    input.type = input.type === "password" ? "text" : "password";
    input.focus();
}

function submitPinAuth(event) {
    event.preventDefault();
    const input = document.getElementById("pinModalInput");
    const errorEl = document.getElementById("pinModalError");
    const card = document.getElementById("pinModalCard");
    const entered = input.value.trim();

    if (pendingPinTargetTab === "superior") {
        if (entered === PIN_SUPERIOR) {
            isSuperiorAuthenticated = true;
            const target = pendingPinTargetTab;
            closePinModal();
            updateRoleLockIndicators();
            showToast("success", "Akses Diterima", "Selamat datang di Monitoring Superior.");
            switchTab(target);
            return;
        }
    } else if (pendingPinTargetTab === "admin") {
        if (entered === PIN_ADMIN) {
            isAdminAuthenticated = true;
            const target = pendingPinTargetTab;
            closePinModal();
            updateRoleLockIndicators();
            showToast("success", "Akses Diterima", "Selamat datang di Panel Admin.");
            switchTab(target);
            return;
        }
    }

    errorEl.textContent = "PIN tidak sesuai. Silakan coba lagi.";
    card.classList.remove("shake");
    void card.offsetWidth; // trigger reflow
    card.classList.add("shake");
    input.select();
}

function lockRole(role) {
    if (role === "superior") isSuperiorAuthenticated = false;
    if (role === "admin") isAdminAuthenticated = false;
    updateRoleLockIndicators();
    showToast("info", "Sesi Dikunci", `Akses ${role === "superior" ? "Monitoring" : "Admin"} telah dikunci.`);
    switchTab("absen");
}

function updateRoleLockIndicators() {
    const supBadge = document.getElementById("superiorLockBadge");
    const admBadge = document.getElementById("adminLockBadge");
    const supDot = document.getElementById("superiorLockDot");
    const admDot = document.getElementById("adminLockDot");

    if (supBadge) {
        supBadge.textContent = isSuperiorAuthenticated ? "Aktif" : "PIN";
        supBadge.classList.toggle("unlocked", isSuperiorAuthenticated);
    }
    if (admBadge) {
        admBadge.textContent = isAdminAuthenticated ? "Aktif" : "PIN";
        admBadge.classList.toggle("unlocked", isAdminAuthenticated);
    }
    if (supDot) supDot.classList.toggle("unlocked", isSuperiorAuthenticated);
    if (admDot) admDot.classList.toggle("unlocked", isAdminAuthenticated);
}

function handleBackdropClose(event, modalId) {
    if (event.target.id === modalId) {
        if (modalId === "pinModal") closePinModal();
        if (modalId === "photoModal") closeModal();
    }
}

/* ==========================================================================
   Attendance Type Selection
   ========================================================================== */

function selectTipeAbsen(tipe) {
    const select = document.getElementById("tipeAbsen");
    if (!select) return;
    select.value = tipe;

    document.querySelectorAll(".tipe-option").forEach((btn) => {
        const isSelected = btn.getAttribute("data-tipe") === tipe;
        btn.classList.toggle("active", isSelected);
        btn.setAttribute("aria-checked", isSelected ? "true" : "false");
    });

    handleTipeAbsenChange();
}

function handleTipeAbsenChange() {
    const tipe = document.getElementById("tipeAbsen").value;
    const cameraSection = document.getElementById("cameraSection");
    const specialNotice = document.getElementById("specialStatusNotice");
    const specialLabel = document.getElementById("specialStatusLabel");
    const shiftTokoRow = document.getElementById("shiftTokoRow");
    const shiftSection = document.getElementById("shiftSection");
    const tokoSection = document.getElementById("tokoSection");
    const shiftInput = document.getElementById("shiftInput");
    const tokoInput = document.getElementById("tokoInput");
    const photoBadge = document.getElementById("photoStatusBadge");

    if (tipe === "OUT") {
        shiftTokoRow.classList.add("hidden");
        shiftSection.classList.add("hidden");
        tokoSection.classList.add("hidden");
        shiftInput.removeAttribute("required");
        tokoInput.removeAttribute("required");

        cameraSection.classList.remove("hidden");
        specialNotice.classList.add("hidden");
        if (currentFotoBase64 === "-") {
            resetFoto();
        }
    } else if (tipe === "Day Off" || tipe === "Cuti") {
        stopLiveCamera();
        shiftTokoRow.classList.add("hidden");
        shiftSection.classList.add("hidden");
        tokoSection.classList.add("hidden");
        shiftInput.removeAttribute("required");
        tokoInput.removeAttribute("required");

        cameraSection.classList.add("hidden");
        specialNotice.classList.remove("hidden");
        if (specialLabel) specialLabel.textContent = tipe;
        currentFotoBase64 = "-";
        if (photoBadge) {
            photoBadge.textContent = "Tidak diperlukan";
            photoBadge.className = "badge done";
        }
    } else {
        shiftTokoRow.classList.remove("hidden");
        shiftSection.classList.remove("hidden");
        tokoSection.classList.remove("hidden");
        shiftInput.setAttribute("required", "true");
        tokoInput.setAttribute("required", "true");

        cameraSection.classList.remove("hidden");
        specialNotice.classList.add("hidden");
        if (currentFotoBase64 === "-") {
            resetFoto();
        }
    }

    updateGpsUI();
    updateSubmitButtonLabel();
}

function updateSubmitButtonLabel() {
    const tipe = document.getElementById("tipeAbsen")?.value || "IN";
    const textEl = document.getElementById("btnSubmitText");
    if (!textEl) return;

    const labels = {
        "IN": "Kirim Absensi Masuk",
        "OUT": "Kirim Absensi Keluar",
        "Day Off": "Kirim Pengajuan Day Off",
        "Cuti": "Kirim Pengajuan Cuti"
    };
    textEl.textContent = labels[tipe] || "Kirim Absensi";
}

/* ==========================================================================
   Master Data & NIK Auto-Lookup
   ========================================================================== */

async function fetchMasterData(options = {}) {
    const { showToastOnSuccess = false } = options;
    const refreshBtns = [
        document.getElementById("btnRefreshMobile"),
        document.getElementById("btnSyncMasterTop")
    ].filter(Boolean);

    refreshBtns.forEach((b) => {
        b.classList.add("is-loading");
        b.disabled = true;
    });

    setSyncStatus("loading", "Menyinkronkan master...");

    try {
        isMasterDataLoaded = false;
        const namaInput = document.getElementById("namaInput");
        if (namaInput && !namaInput.value) {
            namaInput.placeholder = "Memuat data karyawan...";
        }

        const res = await fetch(SCRIPT_URL);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();

        if (data.status === "success") {
            karyawanMap = {};
            if (data.karyawan) {
                Object.keys(data.karyawan).forEach((key) => {
                    karyawanMap[String(key).trim()] = String(data.karyawan[key]).trim();
                });
            }

            tokoList = Array.isArray(data.toko) ? data.toko : [];
            isMasterDataLoaded = true;

            const kCount = Object.keys(karyawanMap).length;
            const tCount = tokoList.length;

            setText("admin-count-karyawan", String(kCount));
            setText("admin-count-toko", String(tCount));
            setSyncStatus("ready", `${kCount} karyawan • ${tCount} toko`);

            populateStoreDropdowns();
            populateKaryawanDropdown();
            renderGeofenceTable();
            lookupNama();
            updateGpsUI();

            if (showToastOnSuccess) {
                showToast("success", "Sinkronisasi Berhasil", `${kCount} karyawan & ${tCount} toko siap digunakan.`);
            }
        } else {
            throw new Error(data.message || "Respon server tidak valid");
        }
    } catch (err) {
        console.error("Gagal mengambil master data:", err);
        setSyncStatus("error", "Gagal memuat master");
        const namaInput = document.getElementById("namaInput");
        if (namaInput && !namaInput.value) {
            namaInput.placeholder = "Gagal memuat data — ketuk Sync Data";
        }
        showToast("error", "Koneksi Master Gagal", "Tidak dapat memuat daftar karyawan/toko. Periksa internet lalu coba lagi.");
    } finally {
        refreshBtns.forEach((b) => {
            b.classList.remove("is-loading");
            b.disabled = false;
        });
    }
}

function setSyncStatus(state, text) {
    setText("mobileSyncStatus", text);
    setText("desktopSyncStatus", text);
    setText("heroMasterText", state === "ready" ? "Master Siap" : state === "error" ? "Server Offline" : "Memuat Master...");
    const dot = document.getElementById("heroMasterDot");
    if (dot) {
        dot.className = "status-dot";
        if (state === "loading") dot.classList.add("loading");
        if (state === "error") dot.classList.add("danger");
    }
}

function populateStoreDropdowns() {
    const tokoSelect = document.getElementById("tokoInput");
    const filterToko = document.getElementById("filterToko");
    const prevToko = tokoSelect ? tokoSelect.value : "";
    const prevFilter = filterToko ? filterToko.value : "";

    if (tokoSelect) {
        tokoSelect.innerHTML = '<option value="">-- Pilih Toko --</option>';
        tokoList.forEach((t) => {
            const opt = document.createElement("option");
            opt.value = t.kode;
            opt.textContent = `${t.kode} - ${t.nama}`;
            tokoSelect.appendChild(opt);
        });
        if (prevToko) tokoSelect.value = prevToko;
    }

    if (filterToko) {
        filterToko.innerHTML = '<option value="">Semua Toko</option>';
        tokoList.forEach((t) => {
            const opt = document.createElement("option");
            opt.value = t.kode;
            opt.textContent = `${t.kode} - ${t.nama}`;
            filterToko.appendChild(opt);
        });
        if (prevFilter) filterToko.value = prevFilter;
    }
}

function populateKaryawanDropdown() {
    const dropdownList = document.getElementById("karyawanDropdownList");
    if (!dropdownList) return;
    dropdownList.innerHTML = "";

    const resetItem = document.createElement("div");
    resetItem.className = "dropdown-item";
    resetItem.innerHTML = "<strong>Semua Karyawan</strong><span class=\"dropdown-item-nik\">Reset</span>";
    resetItem.addEventListener("click", () => pilihKaryawanSlicer("", ""));
    dropdownList.appendChild(resetItem);

    Object.keys(karyawanMap)
        .sort((a, b) => karyawanMap[a].localeCompare(karyawanMap[b]))
        .forEach((nik) => {
            const nama = karyawanMap[nik];
            const item = document.createElement("div");
            item.className = "dropdown-item";
            item.dataset.search = `${nama} ${nik}`.toUpperCase();

            const nameSpan = document.createElement("span");
            nameSpan.innerHTML = `<strong>${escapeHtml(nama)}</strong>`;
            const nikSpan = document.createElement("span");
            nikSpan.className = "dropdown-item-nik";
            nikSpan.textContent = nik;

            item.appendChild(nameSpan);
            item.appendChild(nikSpan);
            item.addEventListener("click", () => pilihKaryawanSlicer(nik, nama));
            dropdownList.appendChild(item);
        });
}

function lookupNama() {
    const nikInput = document.getElementById("nikInput");
    const namaInput = document.getElementById("namaInput");
    const nikHint = document.getElementById("nikLookupHint");
    const namaHint = document.getElementById("namaStatusHint");

    if (!nikInput || !namaInput) return;

    const nik = String(nikInput.value).trim();

    namaInput.classList.remove("is-valid", "is-invalid");
    nikInput.classList.remove("is-valid", "is-invalid");

    if (!nik) {
        namaInput.value = "";
        namaInput.placeholder = isMasterDataLoaded ? "Terisi otomatis dari NIK..." : "Memuat data karyawan...";
        setHint(nikHint, "Wajib diisi", "");
        setHint(namaHint, "Otomatis", "");
        return;
    }

    if (!isMasterDataLoaded) {
        namaInput.value = "";
        namaInput.placeholder = "Sedang sinkronisasi data...";
        setHint(nikHint, "Menunggu master...", "warning");
        setHint(namaHint, "Sinkronisasi", "warning");
        return;
    }

    if (karyawanMap[nik]) {
        namaInput.value = karyawanMap[nik];
        namaInput.classList.add("is-valid");
        nikInput.classList.add("is-valid");
        setHint(nikHint, "NIK Valid", "success");
        setHint(namaHint, "Ditemukan", "success");
    } else {
        namaInput.value = "";
        namaInput.placeholder = "NIK tidak ditemukan di master";
        namaInput.classList.add("is-invalid");
        nikInput.classList.add("is-invalid");
        setHint(nikHint, "Tidak terdaftar", "danger");
        setHint(namaHint, "Cek ulang NIK", "danger");
    }
}

function setHint(el, text, variant) {
    if (!el) return;
    el.textContent = text;
    el.className = "form-hint" + (variant ? ` ${variant}` : "");
}

/* ==========================================================================
   GPS Location Validation & Geofence
   ========================================================================== */

function getGeoLocation(options = {}) {
    const { manual = false } = options;
    const btnRefresh = document.getElementById("btnRefreshGps");

    if (!navigator.geolocation) {
        geoStatus = "error";
        userGeoLocation = "GPS Tidak Didukung";
        userGeoCoords = null;
        updateGpsUI("Browser ini tidak mendukung fitur Geolocation.");
        if (manual) showToast("error", "GPS Tidak Tersedia", "Perangkat/browser Anda tidak mendukung Geolocation.");
        return;
    }

    geoStatus = "loading";
    if (btnRefresh) {
        btnRefresh.classList.add("is-loading");
        btnRefresh.disabled = true;
    }
    updateGpsUI();

    navigator.geolocation.getCurrentPosition(
        (pos) => {
            const { latitude, longitude, accuracy } = pos.coords;
            userGeoCoords = {
                lat: latitude,
                lng: longitude,
                accuracy: Math.round(accuracy || 0),
                updatedAt: new Date()
            };
            userGeoLocation = `${latitude.toFixed(6)},${longitude.toFixed(6)}`;
            geoStatus = "ready";

            if (btnRefresh) {
                btnRefresh.classList.remove("is-loading");
                btnRefresh.disabled = false;
            }
            updateGpsUI();
            if (manual) {
                showToast("success", "Lokasi Diperbarui", `Akurasi GPS ±${userGeoCoords.accuracy} meter.`);
            }
        },
        (err) => {
            geoStatus = "error";
            userGeoCoords = null;
            userGeoLocation = "Lokasi Tidak Diizinkan";
            let reason = "Izin lokasi ditolak. Aktifkan lokasi browser lalu klik Refresh.";
            if (err.code === err.POSITION_UNAVAILABLE) {
                reason = "Sinyal GPS tidak tersedia. Pastikan GPS perangkat menyala.";
            } else if (err.code === err.TIMEOUT) {
                reason = "Waktu deteksi GPS habis. Pindah ke area terbuka lalu coba Refresh.";
            }

            if (btnRefresh) {
                btnRefresh.classList.remove("is-loading");
                btnRefresh.disabled = false;
            }
            updateGpsUI(reason);
            if (manual) {
                showToast("warning", "Gagal Mendeteksi Lokasi", reason);
            }
        },
        {
            enableHighAccuracy: true,
            timeout: 12000,
            maximumAge: 15000
        }
    );
}

function getEffectiveStoreGeofence(kodeToko) {
    if (!kodeToko) return null;

    // 1. Cek dari data toko API bila tersedia (lat/lng/latitude/longitude/radius)
    const apiStore = tokoList.find((t) => String(t.kode) === String(kodeToko));
    if (apiStore) {
        const lat = parseFloat(apiStore.lat ?? apiStore.latitude);
        const lng = parseFloat(apiStore.lng ?? apiStore.longitude ?? apiStore.lon);
        const radius = parseFloat(apiStore.radius ?? apiStore.maxRadius) || 150;
        if (!Number.isNaN(lat) && !Number.isNaN(lng)) {
            return { lat, lng, radius, source: "api" };
        }
    }

    // 2. Fallback ke konfigurasi lokal Admin
    const map = loadGeofenceMap();
    const localCfg = map[kodeToko];
    if (localCfg) {
        const lat = parseFloat(localCfg.lat);
        const lng = parseFloat(localCfg.lng);
        const radius = parseFloat(localCfg.radius) || 150;
        if (!Number.isNaN(lat) && !Number.isNaN(lng)) {
            return { lat, lng, radius, source: "local" };
        }
    }
    return null;
}

function calculateDistanceMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
        Math.sin(dLng / 2) * Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return Math.round(R * c);
}

function formatDistance(meters) {
    if (meters < 1000) return `${meters} m`;
    return `${(meters / 1000).toFixed(2)} km`;
}

function evaluateGeofenceForSelectedStore() {
    const tipe = document.getElementById("tipeAbsen")?.value || "IN";
    const kodeToko = document.getElementById("tokoInput")?.value || "";
    if (tipe !== "IN" || !kodeToko || !userGeoCoords) return null;

    const fence = getEffectiveStoreGeofence(kodeToko);
    if (!fence) return null;

    const distance = calculateDistanceMeters(userGeoCoords.lat, userGeoCoords.lng, fence.lat, fence.lng);
    return {
        distance,
        radius: fence.radius,
        inRange: distance <= fence.radius,
        source: fence.source
    };
}

function updateGpsUI(errorReason = "") {
    const panel = document.getElementById("gpsPanel");
    const spinner = document.getElementById("gpsSpinner");
    const pinIcon = document.getElementById("gpsPinIcon");
    const titleEl = document.getElementById("gpsStatusTitle");
    const coordsEl = document.getElementById("gpsCoordsText");
    const badge = document.getElementById("gpsAccuracyBadge");
    const distBar = document.getElementById("gpsDistanceBar");
    const distLabel = document.getElementById("gpsDistanceLabel");
    const distVal = document.getElementById("gpsDistanceValue");
    const updatedEl = document.getElementById("gpsUpdatedAt");
    const copyBtn = document.getElementById("btnCopyCoords");
    const mapsLink = document.getElementById("linkOpenMaps");

    const heroDot = document.getElementById("heroGpsDot");
    const heroText = document.getElementById("heroGpsText");

    if (!panel) return;
    panel.className = "gps-panel";

    if (geoStatus === "loading") {
        spinner?.classList.remove("hidden");
        pinIcon?.classList.add("hidden");
        titleEl.textContent = "Mendeteksi koordinat GPS...";
        coordsEl.textContent = "Mohon tunggu sebentar dan pastikan izin lokasi aktif.";
        badge.className = "badge off";
        badge.textContent = "Mencari";
        distBar?.classList.add("hidden");
        copyBtn?.classList.add("hidden");
        mapsLink?.classList.add("hidden");
        if (heroDot) heroDot.className = "status-dot loading";
        if (heroText) heroText.textContent = "Mencari GPS...";
        return;
    }

    spinner?.classList.add("hidden");
    pinIcon?.classList.remove("hidden");

    if (geoStatus === "error" || !userGeoCoords) {
        panel.classList.add("error");
        titleEl.textContent = "Lokasi Belum Terdeteksi";
        coordsEl.textContent = errorReason || "Izin lokasi ditolak. Klik Refresh untuk mencoba ulang.";
        badge.className = "badge late";
        badge.textContent = "Offline";
        distBar?.classList.add("hidden");
        copyBtn?.classList.add("hidden");
        mapsLink?.classList.add("hidden");
        updatedEl.textContent = "Gagal mengambil sinyal";
        if (heroDot) heroDot.className = "status-dot danger";
        if (heroText) heroText.textContent = "GPS Nonaktif";
        return;
    }

    // GPS Ready
    const fenceEval = evaluateGeofenceForSelectedStore();
    coordsEl.textContent = `${userGeoCoords.lat.toFixed(6)}, ${userGeoCoords.lng.toFixed(6)}`;
    updatedEl.textContent = `Diperbarui ${userGeoCoords.updatedAt.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;
    copyBtn?.classList.remove("hidden");
    if (mapsLink) {
        mapsLink.href = `https://maps.google.com/?q=${userGeoLocation}`;
        mapsLink.classList.remove("hidden");
    }

    if (fenceEval) {
        distBar?.classList.remove("hidden");
        distLabel.textContent = fenceEval.inRange
            ? `Dalam radius toko (maks ${fenceEval.radius} m)`
            : `Di luar radius toko (maks ${fenceEval.radius} m)`;
        distVal.textContent = formatDistance(fenceEval.distance);
        distVal.style.color = fenceEval.inRange ? "var(--success)" : "var(--danger)";

        if (fenceEval.inRange) {
            panel.classList.add("ready");
            titleEl.textContent = "Lokasi Valid — Dalam Radius";
            badge.className = "badge on-time";
            badge.textContent = `±${userGeoCoords.accuracy} m`;
            if (heroDot) heroDot.className = "status-dot";
            if (heroText) heroText.textContent = `GPS • ${formatDistance(fenceEval.distance)}`;
        } else {
            panel.classList.add("warning");
            titleEl.textContent = "Peringatan: Di Luar Radius Toko";
            badge.className = "badge working";
            badge.textContent = `±${userGeoCoords.accuracy} m`;
            if (heroDot) heroDot.className = "status-dot warning";
            if (heroText) heroText.textContent = `Luar Radius (${formatDistance(fenceEval.distance)})`;
        }
    } else {
        panel.classList.add("ready");
        distBar?.classList.add("hidden");
        titleEl.textContent = "Koordinat GPS Siap";
        badge.className = "badge on-time";
        badge.textContent = `±${userGeoCoords.accuracy} m`;
        if (heroDot) heroDot.className = "status-dot";
        if (heroText) heroText.textContent = `GPS Siap (±${userGeoCoords.accuracy}m)`;
    }
}

async function copyCurrentCoords() {
    if (!userGeoLocation || !userGeoCoords) return;
    try {
        await navigator.clipboard.writeText(userGeoLocation);
        showToast("success", "Koordinat Disalin", userGeoLocation, 2200);
    } catch (e) {
        showToast("info", "Koordinat Anda", userGeoLocation, 3500);
    }
}

/* ==========================================================================
   Live Selfie Camera (getUserMedia) + Native Camera Input Fallback
   ========================================================================== */

async function startLiveCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showToast("warning", "Kamera Langsung Tidak Didukung", "Membuka kamera bawaan perangkat sebagai alternatif.");
        document.getElementById("cameraInput")?.click();
        return;
    }

    const stage = document.getElementById("cameraStage");
    const placeholder = document.getElementById("placeholderFoto");
    const video = document.getElementById("cameraVideo");
    const guide = document.getElementById("cameraFaceGuide");
    const overlay = document.getElementById("cameraLiveOverlay");
    const loading = document.getElementById("cameraLoading");
    const liveControls = document.getElementById("liveControls");
    const previewControls = document.getElementById("previewControls");
    const previewImg = document.getElementById("previewImg");

    stopLiveCamera({ keepUI: true });

    placeholder.classList.add("hidden");
    previewImg.classList.add("hidden");
    previewControls.classList.add("hidden");
    loading.classList.remove("hidden");
    setText("cameraLoadingText", "Mengaktifkan kamera...");

    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            video: {
                facingMode: { ideal: currentCameraFacing },
                width: { ideal: 960 },
                height: { ideal: 720 }
            },
            audio: false
        });

        activeMediaStream = stream;
        video.srcObject = stream;
        video.style.transform = currentCameraFacing === "user" ? "scaleX(-1)" : "none";
        await video.play();

        loading.classList.add("hidden");
        video.classList.remove("hidden");
        guide.classList.remove("hidden");
        overlay.classList.remove("hidden");
        liveControls.classList.remove("hidden");
        stage.classList.add("is-live");
        stage.classList.remove("has-photo");
    } catch (err) {
        console.warn("Kamera live gagal dibuka:", err);
        loading.classList.add("hidden");
        placeholder.classList.remove("hidden");
        liveControls.classList.add("hidden");
        stage.classList.remove("is-live");

        let msg = "Izin kamera ditolak. Izinkan akses kamera atau gunakan tombol Kamera HP.";
        if (err.name === "NotFoundError") msg = "Kamera tidak ditemukan di perangkat ini. Gunakan tombol Kamera HP.";
        if (err.name === "NotReadableError") msg = "Kamera sedang dipakai aplikasi lain.";
        showToast("warning", "Kamera Tidak Aktif", msg, 4500);
    }
}

async function switchCameraFacing() {
    currentCameraFacing = currentCameraFacing === "user" ? "environment" : "user";
    if (activeMediaStream) {
        await startLiveCamera();
    }
}

function stopLiveCamera(options = {}) {
    const { keepUI = false } = options;
    if (activeMediaStream) {
        activeMediaStream.getTracks().forEach((track) => track.stop());
        activeMediaStream = null;
    }

    const video = document.getElementById("cameraVideo");
    if (video) {
        video.srcObject = null;
        video.classList.add("hidden");
    }
    document.getElementById("cameraFaceGuide")?.classList.add("hidden");
    document.getElementById("cameraLiveOverlay")?.classList.add("hidden");
    document.getElementById("liveControls")?.classList.add("hidden");
    document.getElementById("cameraStage")?.classList.remove("is-live");

    if (!keepUI && !currentFotoBase64) {
        document.getElementById("placeholderFoto")?.classList.remove("hidden");
    }
}

function captureLivePhoto() {
    const video = document.getElementById("cameraVideo");
    const flash = document.getElementById("cameraFlash");
    if (!video || !video.videoWidth) {
        showToast("warning", "Kamera Belum Siap", "Tunggu beberapa saat hingga tampilan kamera muncul.");
        return;
    }

    if (flash) {
        flash.classList.add("active");
        setTimeout(() => flash.classList.remove("active"), 180);
    }

    const canvas = document.createElement("canvas");
    const maxWidth = 500;
    const scale = maxWidth / video.videoWidth;
    canvas.width = maxWidth;
    canvas.height = Math.round(video.videoHeight * scale);

    const ctx = canvas.getContext("2d");
    if (currentCameraFacing === "user") {
        ctx.translate(canvas.width, 0);
        ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    if (currentCameraFacing === "user") {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    applyWatermarkToCanvas(ctx, canvas.width, canvas.height);
    currentFotoBase64 = canvas.toDataURL("image/jpeg", 0.65);

    stopLiveCamera({ keepUI: true });
    showCapturedPreview(currentFotoBase64);
    showToast("success", "Foto Selfie Siap", "Foto berhasil diambil dengan watermark waktu & GPS.", 2500);
}

function handlePhotoUpload(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
        showToast("error", "Format Tidak Didukung", "Harap pilih file gambar/foto yang valid.");
        return;
    }

    const loading = document.getElementById("cameraLoading");
    setText("cameraLoadingText", "Memproses foto & watermark...");
    loading?.classList.remove("hidden");

    const reader = new FileReader();
    reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
            const canvas = document.createElement("canvas");
            const maxWidth = 500;
            const scale = maxWidth / img.width;
            canvas.width = maxWidth;
            canvas.height = Math.round(img.height * scale);

            const ctx = canvas.getContext("2d");
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

            applyWatermarkToCanvas(ctx, canvas.width, canvas.height);
            currentFotoBase64 = canvas.toDataURL("image/jpeg", 0.65);

            loading?.classList.add("hidden");
            showCapturedPreview(currentFotoBase64);
            showToast("success", "Foto Diproses", "Watermark waktu & koordinat telah ditambahkan.", 2400);
        };
        img.onerror = () => {
            loading?.classList.add("hidden");
            showToast("error", "Gagal Memproses Foto", "Silakan coba ambil foto ulang.");
        };
        img.src = e.target.result;
    };
    reader.readAsDataURL(file);
}

function applyWatermarkToCanvas(ctx, width, height) {
    const now = new Date();
    const dateStr = now.toLocaleDateString("id-ID", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric"
    }) + " • " + now.toLocaleTimeString("id-ID", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
    });

    const tokoVal = document.getElementById("tokoInput")?.value || "";
    const locationText = userGeoCoords
        ? `GPS: ${userGeoLocation} (±${userGeoCoords.accuracy}m)`
        : (userGeoLocation ? `Lokasi: ${userGeoLocation}` : "Lokasi Tidak Diketahui");

    const barHeight = tokoVal ? 54 : 44;
    const grad = ctx.createLinearGradient(0, height - barHeight - 16, 0, height);
    grad.addColorStop(0, "rgba(15, 23, 42, 0)");
    grad.addColorStop(1, "rgba(15, 23, 42, 0.82)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, height - barHeight - 16, width, barHeight + 16);

    ctx.fillStyle = "#60a5fa";
    ctx.font = "700 12px 'Plus Jakarta Sans', sans-serif";
    ctx.fillText(dateStr, 12, height - (tokoVal ? 32 : 24));

    ctx.fillStyle = "#f8fafc";
    ctx.font = "500 10.5px 'Plus Jakarta Sans', sans-serif";
    ctx.fillText(locationText, 12, height - (tokoVal ? 17 : 10));

    if (tokoVal) {
        ctx.fillStyle = "#cbd5e1";
        ctx.font = "600 10px 'Plus Jakarta Sans', sans-serif";
        ctx.fillText(`Toko: ${tokoVal}`, 12, height - 5);
    }
}

function showCapturedPreview(base64Src) {
    const previewImg = document.getElementById("previewImg");
    const placeholder = document.getElementById("placeholderFoto");
    const previewControls = document.getElementById("previewControls");
    const stage = document.getElementById("cameraStage");
    const badge = document.getElementById("photoStatusBadge");

    placeholder?.classList.add("hidden");
    previewImg.src = base64Src;
    previewImg.classList.remove("hidden");
    previewControls?.classList.remove("hidden");
    stage?.classList.add("has-photo");

    if (badge) {
        badge.textContent = "Foto Siap";
        badge.className = "badge on-time";
    }
}

function retakePhoto() {
    resetFoto();
    startLiveCamera();
}

function resetFoto() {
    stopLiveCamera({ keepUI: true });
    currentFotoBase64 = "";
    const input = document.getElementById("cameraInput");
    if (input) input.value = "";

    document.getElementById("previewImg")?.classList.add("hidden");
    document.getElementById("previewControls")?.classList.add("hidden");
    document.getElementById("placeholderFoto")?.classList.remove("hidden");
    document.getElementById("cameraStage")?.classList.remove("has-photo", "is-live");

    const badge = document.getElementById("photoStatusBadge");
    if (badge) {
        badge.textContent = "Belum ada foto";
        badge.className = "badge off";
    }
}

/* ==========================================================================
   Submit Attendance (Exact API Payload Preserved)
   ========================================================================== */

async function handleAbsenSubmit(event) {
    event.preventDefault();

    const nik = document.getElementById("nikInput").value.trim();
    const nama = document.getElementById("namaInput").value.trim();
    const tipeAbsen = document.getElementById("tipeAbsen").value;
    const shift = tipeAbsen === "IN" ? document.getElementById("shiftInput").value : "-";
    const toko = tipeAbsen === "IN" ? document.getElementById("tokoInput").value : "-";
    const keterangan = document.getElementById("keteranganInput").value.trim();
    const btnSubmit = document.getElementById("btnSubmit");
    const btnText = document.getElementById("btnSubmitText");
    const btnIcon = document.getElementById("btnSubmitIcon");

    if (!nik) {
        showMsg("Harap masukkan NIK karyawan terlebih dahulu.", "error");
        showToast("warning", "NIK Kosong", "Masukkan NIK karyawan Anda.");
        document.getElementById("nikInput").focus();
        return;
    }

    if (!nama) {
        showMsg("NIK tidak ditemukan di data master. Periksa kembali NIK Anda.", "error");
        showToast("warning", "NIK Belum Valid", "Pastikan nama karyawan muncul otomatis sebelum mengirim.");
        document.getElementById("nikInput").focus();
        return;
    }

    if (tipeAbsen === "IN" && !toko) {
        showMsg("Harap pilih lokasi toko terlebih dahulu.", "error");
        showToast("warning", "Toko Belum Dipilih", "Pilih lokasi toko penugasan Anda.");
        document.getElementById("tokoInput").focus();
        return;
    }

    if ((tipeAbsen === "IN" || tipeAbsen === "OUT") && (!currentFotoBase64 || currentFotoBase64 === "-")) {
        showMsg("Harap ambil foto selfie verifikasi terlebih dahulu.", "error");
        showToast("warning", "Foto Wajib Diisi", "Silakan ambil selfie melalui kamera sebelum mengirim absensi.");
        return;
    }

    // Validasi radius geofence opsional (Strict Mode)
    const fenceEval = evaluateGeofenceForSelectedStore();
    if (fenceEval && !fenceEval.inRange && isStrictGeofenceEnabled()) {
        const msg = `Anda berada ${formatDistance(fenceEval.distance)} dari toko (batas maksimal ${fenceEval.radius} m).`;
        showMsg(msg, "error");
        showToast("error", "Di Luar Radius Absensi", msg);
        return;
    }

    const payload = {
        nik,
        nama,
        tipeAbsen,
        shift,
        toko,
        foto: currentFotoBase64 || "-",
        lokasi: userGeoLocation || "Online Web",
        keterangan
    };

    try {
        btnSubmit.disabled = true;
        if (btnIcon) btnIcon.classList.add("hidden");
        const spinner = document.createElement("span");
        spinner.className = "spinner";
        spinner.id = "submitSpinner";
        btnSubmit.prepend(spinner);
        btnText.textContent = "Mengirim absensi...";
        hideMsg();

        const response = await fetch(SCRIPT_URL, {
            method: "POST",
            headers: { "Content-Type": "text/plain;charset=utf-8" },
            body: JSON.stringify(payload)
        });

        const result = await response.json();

        if (result.status === "success") {
            const successMsg = `Absensi ${tipeAbsen} atas nama ${nama} berhasil disimpan!`;
            showMsg(successMsg, "success");
            showToast("success", "Absensi Tercatat", successMsg, 4500);

            saveRecentActivity({
                nik,
                nama,
                tipeAbsen,
                shift,
                toko,
                lokasi: payload.lokasi,
                timestamp: new Date().toISOString()
            });
            renderRecentActivity();

            // Tandai data monitoring perlu disegarkan
            isMonitoringLoaded = false;

            // Reset form halus tanpa reload halaman
            document.getElementById("keteranganInput").value = "";
            if (tipeAbsen === "IN" || tipeAbsen === "OUT") {
                resetFoto();
            }
            if (fenceEval && !fenceEval.inRange && !isStrictGeofenceEnabled()) {
                showToast("warning", "Catatan Jarak GPS", `Absen tersimpan, namun tercatat di luar radius (${formatDistance(fenceEval.distance)}).`, 4500);
            }
        } else {
            throw new Error(result.message || "Gagal menyimpan absensi.");
        }
    } catch (err) {
        console.error("Error submitting:", err);
        const errText = err.message && err.message !== "Failed to fetch"
            ? err.message
            : "Koneksi terputus atau server sedang sibuk. Silakan coba kirim ulang.";
        showMsg(errText, "error");
        showToast("error", "Gagal Mengirim Absensi", errText, 5000);
    } finally {
        btnSubmit.disabled = false;
        document.getElementById("submitSpinner")?.remove();
        if (btnIcon) btnIcon.classList.remove("hidden");
        updateSubmitButtonLabel();
    }
}

function showMsg(message, type) {
    const msgBox = document.getElementById("msgBox");
    if (!msgBox) return;
    msgBox.textContent = message;
    msgBox.className = `status-banner show ${type}`;
}

function hideMsg() {
    const msgBox = document.getElementById("msgBox");
    if (!msgBox) return;
    msgBox.className = "status-banner";
    msgBox.textContent = "";
}

/* ==========================================================================
   Local Recent Activity
   ========================================================================== */

function saveRecentActivity(entry) {
    try {
        const list = JSON.parse(localStorage.getItem(STORAGE_KEYS.RECENT) || "[]");
        list.unshift(entry);
        localStorage.setItem(STORAGE_KEYS.RECENT, JSON.stringify(list.slice(0, 5)));
    } catch (e) {}
}

function renderRecentActivity() {
    const card = document.getElementById("recentActivityCard");
    const listEl = document.getElementById("recentActivityList");
    if (!card || !listEl) return;

    let items = [];
    try {
        items = JSON.parse(localStorage.getItem(STORAGE_KEYS.RECENT) || "[]");
    } catch (e) {}

    if (!items.length) {
        card.classList.add("hidden");
        return;
    }

    card.classList.remove("hidden");
    listEl.innerHTML = "";

    items.forEach((item) => {
        const dt = new Date(item.timestamp);
        const timeStr = !isNaN(dt)
            ? dt.toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
            : "";

        let badgeClass = "done";
        if (item.tipeAbsen === "IN") badgeClass = "on-time";
        else if (item.tipeAbsen === "OUT") badgeClass = "late";
        else badgeClass = "off";

        const row = document.createElement("div");
        row.className = "recent-item";
        row.innerHTML = `
            <div class="recent-item-left">
                <span class="badge ${badgeClass}">${escapeHtml(item.tipeAbsen)}</span>
                <div style="min-width:0;">
                    <div class="recent-item-title">${escapeHtml(item.nama)}</div>
                    <div class="recent-item-sub">${escapeHtml(timeStr)}${item.toko && item.toko !== "-" ? " • " + escapeHtml(item.toko) : ""}</div>
                </div>
            </div>
            <span class="text-small text-muted" style="font-variant-numeric: tabular-nums;">${escapeHtml(item.nik)}</span>
        `;
        listEl.appendChild(row);
    });
}

/* ==========================================================================
   Monitoring Superior
   ========================================================================== */

async function fetchMonitoringData(options = {}) {
    const { showToastOnSuccess = false, silentUI = false } = options;
    const listDiv = document.getElementById("monitoringList");
    const btn = document.getElementById("btnRefreshMonitoring");

    if (btn) {
        btn.classList.add("is-loading");
        btn.disabled = true;
    }

    if (!silentUI && listDiv) {
        listDiv.innerHTML = `
            <div class="skeleton skeleton-card"></div>
            <div class="skeleton skeleton-card"></div>
            <div class="skeleton skeleton-card"></div>
        `;
    }

    try {
        const res = await fetch(`${SCRIPT_URL}?action=getMonitoring`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();

        if (data.status === "success") {
            rawMonitoringData = Array.isArray(data.absenToday) ? data.absenToday : [];
            isMonitoringLoaded = true;
            renderMonitoringList();
            if (showToastOnSuccess) {
                showToast("success", "Data Diperbarui", `${rawMonitoringData.length} log absensi berhasil dimuat.`);
            }
            return true;
        }
        throw new Error(data.message || "Gagal memuat data monitoring.");
    } catch (err) {
        console.error("Gagal get monitoring:", err);
        if (!silentUI && listDiv) {
            listDiv.innerHTML = `
                <div class="empty-state">
                    <div class="empty-state-icon" style="background: var(--danger-soft); color: var(--danger);">
                        <svg class="icon icon-lg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></svg>
                    </div>
                    <h4>Gagal Memuat Data</h4>
                    <p>Terjadi masalah koneksi ke server absensi. Silakan coba muat ulang.</p>
                </div>
            `;
        }
        showToast("error", "Koneksi Monitoring Gagal", "Tidak dapat mengambil data kehadiran saat ini.");
        return false;
    } finally {
        if (btn) {
            btn.classList.remove("is-loading");
            btn.disabled = false;
        }
    }
}

function showDropdownSlicer() {
    document.getElementById("karyawanDropdownList")?.classList.add("open");
}

function filterDropdownSlicer() {
    const input = document.getElementById("searchKaryawanInput");
    const filter = input.value.toUpperCase();
    const div = document.getElementById("karyawanDropdownList");
    const items = div.getElementsByClassName("dropdown-item");

    div.classList.add("open");

    for (let i = 0; i < items.length; i++) {
        if (i === 0) {
            items[i].style.display = "";
            continue;
        }
        const hay = items[i].dataset.search || items[i].textContent.toUpperCase();
        items[i].style.display = hay.indexOf(filter) > -1 ? "" : "none";
    }
}

function pilihKaryawanSlicer(nik, nama) {
    document.getElementById("filterKaryawanVal").value = nik;
    document.getElementById("searchKaryawanInput").value = nama;
    document.getElementById("karyawanDropdownList")?.classList.remove("open");
    document.getElementById("btnClearKaryawan")?.classList.toggle("show", Boolean(nik));
    renderMonitoringList();
}

function applyDatePreset(preset) {
    const startEl = document.getElementById("filterTanggalStart");
    const endEl = document.getElementById("filterTanggalEnd");
    const now = new Date();
    const todayStr = toLocalDateKey(now);

    document.querySelectorAll(".chip-btn[data-range]").forEach((chip) => {
        chip.classList.toggle("active", chip.getAttribute("data-range") === preset);
    });

    if (preset === "today") {
        startEl.value = todayStr;
        endEl.value = todayStr;
    } else if (preset === "7d") {
        const past = new Date(now);
        past.setDate(now.getDate() - 6);
        startEl.value = toLocalDateKey(past);
        endEl.value = todayStr;
    } else if (preset === "month") {
        startEl.value = toLocalDateKey(new Date(now.getFullYear(), now.getMonth(), 1));
        endEl.value = todayStr;
    } else if (preset === "all") {
        startEl.value = "";
        endEl.value = "";
    }

    renderMonitoringList();
}

function resetMonitoringFilters() {
    document.getElementById("filterToko").value = "";
    document.getElementById("filterStatus").value = "";
    pilihKaryawanSlicer("", "");
    applyDatePreset("today");
}

function computeLateMinutes(dateObj, shift) {
    const limitStr = SHIFT_LIMIT[shift];
    if (!limitStr || isNaN(dateObj)) return 0;
    const [limH, limM] = limitStr.split(":").map(Number);
    const limitMinutes = limH * 60 + limM;
    const actualMinutes = dateObj.getHours() * 60 + dateObj.getMinutes();
    return actualMinutes > limitMinutes ? actualMinutes - limitMinutes : 0;
}

function buildFilteredAttendance({ startDate, endDate, toko, karyawanNik, status }) {
    const filteredRaw = rawMonitoringData.filter((item) => {
        const matchToko = !toko || String(item.toko) === String(toko);
        const matchKaryawan = !karyawanNik || String(item.nik) === String(karyawanNik);

        let matchDate = true;
        if ((startDate || endDate) && item.timestamp) {
            const itemDate = new Date(item.timestamp);
            if (!isNaN(itemDate)) {
                const key = toLocalDateKey(itemDate);
                if (startDate && key < startDate) matchDate = false;
                if (endDate && key > endDate) matchDate = false;
            }
        }
        return matchToko && matchKaryawan && matchDate;
    });

    const grouped = {};
    filteredRaw.forEach((item) => {
        let dateKey = "unknown_date";
        if (item.timestamp) {
            const d = new Date(item.timestamp);
            if (!isNaN(d)) dateKey = toLocalDateKey(d);
        }

        const groupKey = `${item.nik}_${dateKey}`;
        if (!grouped[groupKey]) {
            grouped[groupKey] = {
                nik: item.nik,
                nama: item.nama,
                toko: item.toko,
                shift: item.shift,
                tanggalStr: dateKey,
                in: null,
                out: null,
                statusSpecial: null,
                isLate: false,
                lateMinutes: 0,
                keteranganList: []
            };
        }

        if (item.keterangan && String(item.keterangan).trim() !== "" && String(item.keterangan).trim() !== "-") {
            const note = String(item.keterangan).trim();
            if (!grouped[groupKey].keteranganList.includes(note)) {
                grouped[groupKey].keteranganList.push(note);
            }
        }

        const tipeUp = String(item.tipe || "").toUpperCase();
        if (tipeUp === "DAY OFF" || tipeUp === "CUTI") {
            grouped[groupKey].statusSpecial = item.tipe;
        }
        if (tipeUp === "IN") {
            grouped[groupKey].in = item;
            grouped[groupKey].shift = item.shift;
            grouped[groupKey].toko = item.toko;
            const dIn = new Date(item.timestamp);
            const lateMins = computeLateMinutes(dIn, item.shift);
            if (lateMins > 0) {
                grouped[groupKey].isLate = true;
                grouped[groupKey].lateMinutes = lateMins;
            }
        }
        if (tipeUp === "OUT") {
            grouped[groupKey].out = item;
            if (!grouped[groupKey].toko || grouped[groupKey].toko === "-") {
                grouped[groupKey].toko = item.toko;
            }
        }
    });

    let userList = Object.values(grouped).sort((a, b) => {
        const cmpDate = b.tanggalStr.localeCompare(a.tanggalStr);
        if (cmpDate !== 0) return cmpDate;
        return String(a.nama || "").localeCompare(String(b.nama || ""));
    });

    if (status) {
        userList = userList.filter((u) => {
            if (status === "WORKING") return u.in && !u.out && !u.statusSpecial;
            if (status === "DONE") return u.in && u.out && !u.statusSpecial;
            if (status === "LATE") return u.isLate;
            if (status === "OFF") return Boolean(u.statusSpecial);
            return true;
        });
    }

    return { userList, filteredRaw };
}

function renderMonitoringList() {
    const startDate = document.getElementById("filterTanggalStart").value;
    const endDate = document.getElementById("filterTanggalEnd").value;
    const selectedToko = document.getElementById("filterToko").value;
    const selectedStatus = document.getElementById("filterStatus").value;
    const selectedKaryawan = document.getElementById("filterKaryawanVal").value;

    const listDiv = document.getElementById("monitoringList");
    if (!listDiv) return;

    const { userList, filteredRaw } = buildFilteredAttendance({
        startDate,
        endDate,
        toko: selectedToko,
        karyawanNik: selectedKaryawan,
        status: selectedStatus
    });

    currentFilteredUserList = userList;
    currentFilteredRawLogs = filteredRaw;

    // Hitung statistik yang akurat (memisahkan Hadir vs Cuti/Off)
    let countHadir = 0;
    let countWorking = 0;
    let countDone = 0;
    let countLate = 0;
    let countOff = 0;

    userList.forEach((u) => {
        if (u.statusSpecial) {
            countOff++;
        } else {
            countHadir++;
            if (u.in && !u.out) countWorking++;
            if (u.in && u.out) countDone++;
            if (u.isLate) countLate++;
        }
    });

    setText("stat-total", String(countHadir));
    setText("stat-working", String(countWorking));
    setText("stat-done", String(countDone));
    setText("stat-late", String(countLate));
    setText("stat-off", String(countOff));
    setText("exportSummaryText", `Menampilkan ${userList.length} rekap harian (${filteredRaw.length} log aktivitas)`);

    listDiv.innerHTML = "";

    if (userList.length === 0) {
        listDiv.innerHTML = `
            <div class="empty-state">
                <div class="empty-state-icon">
                    <svg class="icon icon-lg" viewBox="0 0 24 24"><rect width="18" height="18" x="3" y="4" rx="2"/><line x1="16" x2="16" y1="2" y2="6"/><line x1="8" x2="8" y1="2" y2="6"/><line x1="3" x2="21" y1="10" y2="10"/></svg>
                </div>
                <h4>Belum Ada Data Kehadiran</h4>
                <p>Coba perluas rentang tanggal atau reset filter untuk melihat riwayat absensi lainnya.</p>
            </div>
        `;
        return;
    }

    userList.forEach((user) => {
        listDiv.appendChild(createMonitoringCard(user));
    });
}

function createMonitoringCard(user) {
    const card = document.createElement("article");
    card.className = "user-card";

    const initials = getInitials(user.nama);
    let displayDate = "";
    if (user.tanggalStr && user.tanggalStr !== "unknown_date") {
        const [y, m, d] = user.tanggalStr.split("-");
        displayDate = `${d}/${m}/${y}`;
    }

    let statusBadgeHtml = `<span class="badge working">Bertugas</span>`;
    if (user.statusSpecial) {
        statusBadgeHtml = `<span class="badge off">${escapeHtml(user.statusSpecial)}</span>`;
    } else if (user.in && user.out) {
        statusBadgeHtml = `<span class="badge done">Selesai</span>`;
    } else if (!user.in && user.out) {
        statusBadgeHtml = `<span class="badge done">OUT Saja</span>`;
    }

    const lateBadgeHtml = user.statusSpecial
        ? ""
        : user.isLate
            ? `<span class="badge late">Telat ${user.lateMinutes}m</span>`
            : `<span class="badge on-time">Tepat Waktu</span>`;

    const storeLabel = user.toko && user.toko !== "-" ? user.toko : "-";

    const headerHtml = `
        <div class="user-card-header">
            <div class="user-card-identity">
                <div class="avatar-initials" aria-hidden="true">${escapeHtml(initials)}</div>
                <div style="min-width:0;">
                    <div class="user-name">${escapeHtml(user.nama || "Tanpa Nama")}</div>
                    <div class="user-submeta">
                        <span>NIK ${escapeHtml(user.nik)}</span>
                        ${displayDate ? `<span>• ${escapeHtml(displayDate)}</span>` : ""}
                        ${!user.statusSpecial && user.shift && user.shift !== "-" ? `<span>• ${escapeHtml(user.shift)}</span>` : ""}
                    </div>
                </div>
            </div>
            <span class="store-tag">${escapeHtml(storeLabel)}</span>
        </div>
        <div class="badge-row">
            ${statusBadgeHtml}
            ${lateBadgeHtml}
        </div>
    `;

    card.innerHTML = headerHtml;

    if (user.statusSpecial) {
        const p = document.createElement("div");
        p.className = "io-note";
        p.textContent = `Karyawan tercatat dalam status ${user.statusSpecial}.${user.keteranganList.length ? " Catatan: " + user.keteranganList.join("; ") : ""}`;
        card.appendChild(p);
        return card;
    }

    const ioGrid = document.createElement("div");
    ioGrid.className = "io-grid";
    ioGrid.appendChild(buildIOBox("IN", user.in, user.nama, displayDate));
    ioGrid.appendChild(buildIOBox("OUT", user.out, user.nama, displayDate));
    card.appendChild(ioGrid);

    if (user.keteranganList.length > 0) {
        const noteEl = document.createElement("div");
        noteEl.className = "io-note";
        noteEl.textContent = `Catatan: ${user.keteranganList.join(" • ")}`;
        card.appendChild(noteEl);
    }

    return card;
}

function buildIOBox(type, record, nama, displayDate) {
    const box = document.createElement("div");
    box.className = "io-box";

    const label = document.createElement("span");
    label.className = `io-label ${type === "IN" ? "in" : "out"}`;
    label.textContent = type === "IN" ? "Masuk (IN)" : "Keluar (OUT)";
    box.appendChild(label);

    const thumb = document.createElement("div");
    thumb.className = "thumb-box";

    let timeStr = "--:--";
    if (record) {
        const dt = new Date(record.timestamp);
        if (!isNaN(dt)) {
            const hh = String(dt.getHours()).padStart(2, "0");
            const mm = String(dt.getMinutes()).padStart(2, "0");
            timeStr = `${hh}:${mm}`;
        }

        const photoSrc = record.foto && String(record.foto).trim() !== "" && record.foto !== "-" ? String(record.foto).trim() : "";
        if (photoSrc) {
            const img = document.createElement("img");
            img.src = photoSrc;
            img.alt = `Foto ${type} ${nama}`;
            img.loading = "lazy";
            img.addEventListener("click", () => {
                viewLargePhoto({
                    src: photoSrc,
                    title: `${nama} — ${type === "IN" ? "Masuk" : "Keluar"}`,
                    meta: `${displayDate} • ${timeStr}${record.toko && record.toko !== "-" ? " • " + record.toko : ""}`,
                    lokasi: record.lokasi
                });
            });
            img.addEventListener("error", () => {
                thumb.innerHTML = "<span>Foto gagal dimuat</span>";
            });
            thumb.appendChild(img);
        } else {
            thumb.textContent = "Tanpa Foto";
        }
    } else {
        thumb.textContent = "Belum Absen";
    }
    box.appendChild(thumb);

    const timeEl = document.createElement("div");
    timeEl.className = "io-time";
    timeEl.textContent = timeStr;
    box.appendChild(timeEl);

    if (record && record.lokasi && String(record.lokasi).includes(",")) {
        const mapsA = document.createElement("a");
        mapsA.className = "btn-link-inline";
        mapsA.href = `https://maps.google.com/?q=${encodeURIComponent(record.lokasi)}`;
        mapsA.target = "_blank";
        mapsA.rel = "noopener";
        mapsA.innerHTML = `<svg class="icon icon-sm" viewBox="0 0 24 24"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg><span>Lihat Maps</span>`;
        box.appendChild(mapsA);
    }

    return box;
}

/* ==========================================================================
   Photo Preview Modal
   ========================================================================== */

function viewLargePhoto({ src, title = "Foto Absensi", meta = "", lokasi = "" }) {
    const modal = document.getElementById("photoModal");
    const img = document.getElementById("modalImg");
    const titleEl = document.getElementById("photoModalTitle");
    const metaEl = document.getElementById("photoModalMeta");
    const mapsBtn = document.getElementById("photoModalMaps");

    img.src = src;
    titleEl.textContent = title;
    metaEl.textContent = meta;

    if (lokasi && String(lokasi).includes(",")) {
        mapsBtn.href = `https://maps.google.com/?q=${encodeURIComponent(lokasi)}`;
        mapsBtn.classList.remove("hidden");
    } else {
        mapsBtn.classList.add("hidden");
    }

    modal.classList.add("open");
}

function closeModal() {
    document.getElementById("photoModal")?.classList.remove("open");
}

/* ==========================================================================
   Export Report (Excel .xlsx via SheetJS & CSV UTF-8 BOM)
   ========================================================================== */

async function exportMonitoringReport(format, source) {
    if (!isMonitoringLoaded) {
        showToast("info", "Mengambil Data...", "Sedang menyiapkan data absensi terbaru untuk diekspor.", 2500);
        const ok = await fetchMonitoringData({ silentUI: true });
        if (!ok) return;
    }

    let startDate = "";
    let endDate = "";
    let toko = "";
    let karyawanNik = "";
    let status = "";

    if (source === "admin") {
        startDate = document.getElementById("adminExportStart").value;
        endDate = document.getElementById("adminExportEnd").value;
    } else {
        startDate = document.getElementById("filterTanggalStart").value;
        endDate = document.getElementById("filterTanggalEnd").value;
        toko = document.getElementById("filterToko").value;
        karyawanNik = document.getElementById("filterKaryawanVal").value;
        status = document.getElementById("filterStatus").value;
    }

    const { userList, filteredRaw } = buildFilteredAttendance({
        startDate,
        endDate,
        toko,
        karyawanNik,
        status
    });

    if (userList.length === 0) {
        showToast("warning", "Data Kosong", "Tidak ada data absensi pada rentang tanggal/filter yang dipilih.");
        return;
    }

    const recapRows = userList.map((u, idx) => {
        const dIn = u.in ? new Date(u.in.timestamp) : null;
        const dOut = u.out ? new Date(u.out.timestamp) : null;
        const fmtTime = (d) => (d && !isNaN(d) ? `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}` : "-");

        let statusText = "Bertugas";
        if (u.statusSpecial) statusText = u.statusSpecial;
        else if (u.in && u.out) statusText = "Selesai";
        else if (!u.in && u.out) statusText = "OUT Saja";

        return {
            "No": idx + 1,
            "Tanggal": u.tanggalStr !== "unknown_date" ? u.tanggalStr : "-",
            "NIK": String(u.nik),
            "Nama Karyawan": u.nama || "-",
            "Toko": u.toko && u.toko !== "-" ? u.toko : "-",
            "Shift": u.shift && u.shift !== "-" ? u.shift : "-",
            "Status": statusText,
            "Keterlambatan": u.statusSpecial ? "-" : (u.isLate ? `Terlambat (${u.lateMinutes} menit)` : "Tepat Waktu"),
            "Jam Masuk": fmtTime(dIn),
            "Lokasi Masuk": u.in?.lokasi || "-",
            "Jam Keluar": fmtTime(dOut),
            "Lokasi Keluar": u.out?.lokasi || "-",
            "Keterangan": u.keteranganList.join("; ") || "-"
        };
    });

    const detailRows = filteredRaw.map((r, idx) => {
        const dt = r.timestamp ? new Date(r.timestamp) : null;
        const dateStr = dt && !isNaN(dt) ? toLocalDateKey(dt) : "-";
        const timeStr = dt && !isNaN(dt) ? dt.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "-";
        const mapsUrl = r.lokasi && String(r.lokasi).includes(",") ? `https://maps.google.com/?q=${r.lokasi}` : "-";

        return {
            "No": idx + 1,
            "Tanggal": dateStr,
            "Waktu": timeStr,
            "NIK": String(r.nik),
            "Nama Karyawan": r.nama || "-",
            "Tipe": r.tipe || "-",
            "Shift": r.shift || "-",
            "Toko": r.toko || "-",
            "Koordinat GPS": r.lokasi || "-",
            "Link Google Maps": mapsUrl,
            "Keterangan": r.keterangan || "-"
        };
    });

    const rangeLabel = startDate || endDate
        ? `${startDate || "awal"}_sd_${endDate || "akhir"}`
        : "semua_riwayat";
    const fileBase = `rekap_absen_nangorian_${rangeLabel}`;

    if (format === "xlsx" && typeof window.XLSX !== "undefined") {
        const wb = window.XLSX.utils.book_new();
        const wsRecap = window.XLSX.utils.json_to_sheet(recapRows);
        const wsDetail = window.XLSX.utils.json_to_sheet(detailRows);

        wsRecap["!cols"] = [
            { wch: 5 }, { wch: 12 }, { wch: 14 }, { wch: 24 }, { wch: 12 },
            { wch: 10 }, { wch: 12 }, { wch: 22 }, { wch: 11 }, { wch: 22 },
            { wch: 11 }, { wch: 22 }, { wch: 26 }
        ];
        wsDetail["!cols"] = [
            { wch: 5 }, { wch: 12 }, { wch: 11 }, { wch: 14 }, { wch: 24 },
            { wch: 10 }, { wch: 10 }, { wch: 12 }, { wch: 22 }, { wch: 42 }, { wch: 24 }
        ];

        window.XLSX.utils.book_append_sheet(wb, wsRecap, "Rekap Harian");
        window.XLSX.utils.book_append_sheet(wb, wsDetail, "Log Detail");
        window.XLSX.writeFile(wb, `${fileBase}.xlsx`);

        showToast("success", "Ekspor Excel Berhasil", `${recapRows.length} rekap harian diunduh sebagai ${fileBase}.xlsx.`);
        return;
    }

    if (format === "xlsx" && typeof window.XLSX === "undefined") {
        showToast("warning", "Library Excel Belum Siap", "Mengunduh otomatis dalam format CSV yang kompatibel dengan Excel.");
    }

    downloadCsvFile(recapRows, `${fileBase}.csv`);
    showToast("success", "Ekspor CSV Berhasil", `${recapRows.length} rekap harian diunduh sebagai ${fileBase}.csv.`);
}

function downloadCsvFile(rows, filename) {
    if (!rows.length) return;
    const headers = Object.keys(rows[0]);
    const escapeCsv = (val) => {
        const str = String(val ?? "");
        if (/[",\n\r]/.test(str)) {
            return `"${str.replace(/"/g, '""')}"`;
        }
        return str;
    };

    const lines = [
        headers.map(escapeCsv).join(","),
        ...rows.map((row) => headers.map((h) => escapeCsv(row[h])).join(","))
    ];

    const bom = "\uFEFF";
    const blob = new Blob([bom + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
}

/* ==========================================================================
   Admin Geofence Settings (Client-side enhancement)
   ========================================================================== */

function loadGeofenceMap() {
    try {
        return JSON.parse(localStorage.getItem(STORAGE_KEYS.GEOFENCE) || "{}");
    } catch (e) {
        return {};
    }
}

function isStrictGeofenceEnabled() {
    try {
        return localStorage.getItem(STORAGE_KEYS.STRICT_GEO) === "true";
    } catch (e) {
        return false;
    }
}

function loadStrictGeofenceUI() {
    const toggle = document.getElementById("strictGeofenceToggle");
    if (toggle) toggle.checked = isStrictGeofenceEnabled();
}

function saveStrictGeofenceSetting() {
    const toggle = document.getElementById("strictGeofenceToggle");
    try {
        localStorage.setItem(STORAGE_KEYS.STRICT_GEO, toggle.checked ? "true" : "false");
    } catch (e) {}
    showToast("info", toggle.checked ? "Mode Ketat Diaktifkan" : "Mode Ketat Dinonaktifkan", toggle.checked ? "Absen IN di luar radius akan diblokir." : "Absen IN di luar radius hanya menampilkan peringatan.");
}

function renderGeofenceTable() {
    const tbody = document.getElementById("geofenceTableBody");
    if (!tbody) return;

    if (!tokoList.length) {
        tbody.innerHTML = '<tr><td colspan="5" class="text-muted" style="text-align:center; padding:18px;">Belum ada data toko dari master.</td></tr>';
        return;
    }

    const savedMap = loadGeofenceMap();
    tbody.innerHTML = "";

    tokoList.forEach((toko) => {
        const saved = savedMap[toko.kode] || {};
        const latVal = saved.lat ?? toko.lat ?? toko.latitude ?? "";
        const lngVal = saved.lng ?? toko.lng ?? toko.longitude ?? "";
        const radVal = saved.radius ?? toko.radius ?? 150;

        const tr = document.createElement("tr");
        tr.dataset.kode = toko.kode;
        tr.innerHTML = `
            <td><strong>${escapeHtml(toko.kode)}</strong><div class="text-small text-muted">${escapeHtml(toko.nama)}</div></td>
            <td><input type="text" class="geofence-input geo-lat" placeholder="-6.200000" value="${escapeHtml(latVal)}"></td>
            <td><input type="text" class="geofence-input geo-lng" placeholder="106.816666" value="${escapeHtml(lngVal)}"></td>
            <td><input type="number" class="geofence-input geo-rad" min="10" max="5000" value="${escapeHtml(radVal)}"></td>
            <td><button type="button" class="btn btn-soft btn-sm">Pakai GPS</button></td>
        `;

        tr.querySelector("button").addEventListener("click", () => {
            if (!userGeoCoords) {
                showToast("warning", "GPS Belum Siap", "Tunggu sinyal GPS aktif di perangkat ini terlebih dahulu.");
                getGeoLocation({ manual: true });
                return;
            }
            tr.querySelector(".geo-lat").value = userGeoCoords.lat.toFixed(6);
            tr.querySelector(".geo-lng").value = userGeoCoords.lng.toFixed(6);
            showToast("success", "Koordinat Diisi", `Titik saat ini disalin untuk ${toko.kode}. Klik Simpan Geofence.`);
        });

        tbody.appendChild(tr);
    });
}

function saveGeofenceSettings() {
    const rows = document.querySelectorAll("#geofenceTableBody tr[data-kode]");
    const map = {};

    rows.forEach((tr) => {
        const kode = tr.dataset.kode;
        const lat = tr.querySelector(".geo-lat")?.value.trim();
        const lng = tr.querySelector(".geo-lng")?.value.trim();
        const radius = parseInt(tr.querySelector(".geo-rad")?.value, 10) || 150;

        if (lat && lng && !Number.isNaN(parseFloat(lat)) && !Number.isNaN(parseFloat(lng))) {
            map[kode] = { lat: parseFloat(lat), lng: parseFloat(lng), radius };
        }
    });

    try {
        localStorage.setItem(STORAGE_KEYS.GEOFENCE, JSON.stringify(map));
    } catch (e) {}
    updateGpsUI();
    showToast("success", "Geofence Disimpan", `${Object.keys(map).length} titik toko berhasil disimpan di perangkat ini.`);
}

/* ==========================================================================
   Toast Notifications
   ========================================================================== */

function showToast(type, title, message = "", duration = 3500) {
    const container = document.getElementById("toastContainer");
    if (!container) return;

    const icons = {
        success: `<svg class="icon icon-sm" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>`,
        error: `<svg class="icon icon-sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="m15 9-6 6M9 9l6 6"/></svg>`,
        warning: `<svg class="icon icon-sm" viewBox="0 0 24 24"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" x2="12" y1="9" y2="13"/><line x1="12" x2="12.01" y1="17" y2="17"/></svg>`,
        info: `<svg class="icon icon-sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="16" y2="12"/><line x1="12" x2="12.01" y1="8" y2="8"/></svg>`
    };

    const toast = document.createElement("div");
    toast.className = `toast ${type}`;
    toast.innerHTML = `
        <span class="toast-icon">${icons[type] || icons.info}</span>
        <div class="toast-body">
            <div class="toast-title">${escapeHtml(title)}</div>
            ${message ? `<div class="toast-message">${escapeHtml(message)}</div>` : ""}
        </div>
        <button type="button" class="toast-close" aria-label="Tutup notifikasi">
            <svg class="icon icon-sm" viewBox="0 0 24 24"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>
    `;

    const dismiss = () => {
        if (toast.classList.contains("leaving")) return;
        toast.classList.add("leaving");
        setTimeout(() => toast.remove(), 210);
    };

    toast.querySelector(".toast-close").addEventListener("click", dismiss);
    container.appendChild(toast);

    if (duration > 0) {
        setTimeout(dismiss, duration);
    }
}

/* ==========================================================================
   Utilities
   ========================================================================== */

function toLocalDateKey(dateObj) {
    const yyyy = dateObj.getFullYear();
    const mm = String(dateObj.getMonth() + 1).padStart(2, "0");
    const dd = String(dateObj.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
}

function getInitials(name) {
    const clean = String(name || "?").trim();
    if (!clean) return "?";
    const parts = clean.split(/\s+/);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function setText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
}
