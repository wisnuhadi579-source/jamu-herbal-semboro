import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, ArrowUpRight, BarChart3, Calendar, Check, ClipboardList,
  Download, Eye, EyeOff, FileText, LayoutDashboard, Lock, Menu,
  Package, Plus, RefreshCw, RotateCcw, Search, Settings,
  ShoppingBag, Sprout, Trash2, TrendingUp, Unlock, X
} from "lucide-react";
import {
  createSale, deleteSale,
  saveProduct, fetchStore, updateSale,
  recordStocktake, authenticateOwnerApi, logoutOwnerApi,
  isSupabaseConfigured,
  fetchKulakanStore, createKulakanRecord, payKulakanRecord
} from "./lib/data";
import type { Product, Sale, ViewName } from "./types";

const money = (n: number) =>
  new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0
  }).format(n || 0);

const formatIndonesianDate = (d: Date = new Date()) => {
  try {
    return new Intl.DateTimeFormat("id-ID", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric"
    }).format(d);
  } catch {
    return d.toLocaleDateString("id-ID");
  }
};

export function getJakartaDateParts(d: Date = new Date()): {
  year: number;
  month: number;
  day: number;
  isoDate: string;
  monthIso: string;
  monthNameLong: string;
  monthNameShort: string;
  lastDayNum: number;
  monthRangeLabelShort: string;
} {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  const formatted = formatter.format(d);
  const [yearStr, monthStr, dayStr] = formatted.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);

  const isoDate = `${yearStr}-${monthStr}-${dayStr}`;
  const monthIso = `${yearStr}-${monthStr}`;

  const shortMap = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  const longMap = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

  const monthNameShort = shortMap[month - 1] || "";
  const monthNameLong = longMap[month - 1] || "";

  const lastDayNum = new Date(year, month, 0).getDate();
  const monthRangeLabelShort = `1 ${monthNameShort} ${year} - ${lastDayNum} ${monthNameShort} ${year}`;

  return {
    year,
    month,
    day,
    isoDate,
    monthIso,
    monthNameLong,
    monthNameShort,
    lastDayNum,
    monthRangeLabelShort
  };
}

export function getJakartaTodayIso(d: Date = new Date()): string {
  return getJakartaDateParts(d).isoDate;
}

export function getJakartaYesterdayIso(d: Date = new Date()): string {
  const { year, month, day } = getJakartaDateParts(d);
  const yDate = new Date(Date.UTC(year, month - 1, day - 1));
  const yYear = yDate.getUTCFullYear();
  const yMonth = String(yDate.getUTCMonth() + 1).padStart(2, "0");
  const yDay = String(yDate.getUTCDate()).padStart(2, "0");
  return `${yYear}-${yMonth}-${yDay}`;
}

const getTodayIsoDate = () => getJakartaTodayIso();

function getSaleDate(s: Sale): string {
  if ((s as any).tanggal && /^\d{4}-\d{2}-\d{2}/.test((s as any).tanggal)) {
    return (s as any).tanggal.slice(0, 10);
  }
  if ((s as any).date && /^\d{4}-\d{2}-\d{2}/.test((s as any).date)) {
    return (s as any).date.slice(0, 10);
  }
  const match = (s.invoice_no || "").match(/TRX-(\d{4})(\d{2})(\d{2})/);
  if (match) {
    return `${match[1]}-${match[2]}-${match[3]}`;
  }
  const raw = s.created_at || "";
  if (raw && /^\d{4}-\d{2}-\d{2}/.test(raw)) {
    return raw.slice(0, 10);
  }
  try {
    const d = new Date(s.created_at);
    if (!isNaN(d.getTime())) {
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      return `${year}-${month}-${day}`;
    }
  } catch {
    // ignore
  }
  return "";
}

function formatSaleDisplayDate(s: Sale): string {
  const saleDateStr = getSaleDate(s);
  if (saleDateStr && /^\d{4}-\d{2}-\d{2}$/.test(saleDateStr)) {
    const [y, m, d] = saleDateStr.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    if (!Number.isNaN(dt.getTime())) {
      try {
        return new Intl.DateTimeFormat("id-ID", {
          timeZone: "Asia/Jakarta",
          day: "numeric",
          month: "short",
          year: "numeric"
        }).format(dt);
      } catch {
        return saleDateStr;
      }
    }
  }
  return "—";
}

function formatSaleTimestamp(s: Sale): string {
  const raw = s.created_at;
  if (raw) {
    const dt = new Date(raw);
    if (!Number.isNaN(dt.getTime())) {
      try {
        return dt.toLocaleString("id-ID", {
          timeZone: "Asia/Jakarta",
          dateStyle: "full",
          timeStyle: "short"
        });
      } catch {
        // fallback below
      }
    }
  }
  return formatSaleDisplayDate(s);
}

const PRODUCT_ORDER = [
  "H",
  "KS",
  "SS",
  "SP",
  "M",
  "K",
  "O",
  "P",
  "B",
  "HJ",
  "PB",
  "PLS",
  "DRT",
  "KCM",
  "ML"
];

function sortProductsByOrder(prods: Product[]): Product[] {
  return [...prods].sort((a, b) => {
    const getCode = (p: Product) => {
      const code = (p.sku || p.code || p.kode || p.name || "").trim().toUpperCase();
      if (code === "MADU LANANG" || code.includes("MADU")) return "ML";
      return code;
    };
    const codeA = getCode(a);
    const codeB = getCode(b);
    let idxA = PRODUCT_ORDER.indexOf(codeA);
    let idxB = PRODUCT_ORDER.indexOf(codeB);
    if (idxA === -1) idxA = 999;
    if (idxB === -1) idxB = 999;
    if (idxA !== idxB) return idxA - idxB;
    return (a.urutan || 0) - (b.urutan || 0);
  });
}

const nav: { id: ViewName; label: string; icon: typeof LayoutDashboard }[] = [
  { id: "dashboard", label: "Ringkasan", icon: LayoutDashboard },
  { id: "inventory", label: "Barang & stok", icon: Package },
  { id: "history", label: "Riwayat transaksi", icon: ClipboardList },
  { id: "reports", label: "Laporan", icon: BarChart3 },
  { id: "kulakan", label: "Kulakan Wisnu", icon: ShoppingBag }
];

export default function App() {
  const [view, setView] = useState<ViewName>("dashboard");
  const [products, setProducts] = useState<Product[]>([]);
  const [sales, setSales] = useState<Sale[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [mobileNav, setMobileNav] = useState(false);
  const [search, setSearch] = useState("");
  const [historyDateFilter, setHistoryDateFilter] = useState("");
  const [showAddSale, setShowAddSale] = useState(false);
  const [isLocked, setIsLocked] = useState(true);
  const [showUnlockModal, setShowUnlockModal] = useState(false);
  const [unlockCode, setUnlockCode] = useState("");
  const [showUnlockPassword, setShowUnlockPassword] = useState(false);
  const [unlockError, setUnlockError] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [pendingAction, setPendingAction] = useState<"addSale" | "dailyStock" | "quickStock" | "kulakanInput" | null>(null);
  const [pendingProduct, setPendingProduct] = useState<Product | null>(null);
  const [showKulakanInputModal, setShowKulakanInputModal] = useState(false);

  const openUnlockModal = useCallback((
    action: "addSale" | "dailyStock" | "quickStock" | "kulakanInput" | null = null,
    product: Product | null = null,
    message = "Silakan buka mode pemilik untuk melanjutkan."
  ) => {
    setPendingAction(action);
    setPendingProduct(product);
    setUnlockCode("");
    setShowUnlockPassword(false);
    setUnlockError(message);
    setShowUnlockModal(true);
  }, []);

  const closeUnlockModal = useCallback(() => {
    setShowUnlockModal(false);
    setUnlockCode("");
    setShowUnlockPassword(false);
    setUnlockError("");
    setPendingAction(null);
    setPendingProduct(null);
  }, []);

  // Modals
  const [showProductForm, setShowProductForm] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [productDraft, setProductDraft] = useState({
    name: "",
    sku: "",
    category: "Jamu Cair",
    unit: "BOTOL",
    buy_price: "5000",
    sell_price: "8000",
    stock: "10",
    min_stock: "3"
  });

  // Quick single stock editing
  const [quickStockProduct, setQuickStockProduct] = useState<Product | null>(null);
  const [quickStockVal, setQuickStockVal] = useState<number>(0);

  // Daily batch stock editing
  const [showDailyStockModal, setShowDailyStockModal] = useState(false);
  const [dailyStockDraft, setDailyStockDraft] = useState<Record<string, number | "">>({});
  const [dailyStatusDraft, setDailyStatusDraft] = useState<Record<string, string>>({});
  const [dailyStockDate, setDailyStockDate] = useState<string>(getTodayIsoDate);

  // Live actual date for header
  const [currentDate, setCurrentDate] = useState<Date>(() => new Date());

  useEffect(() => {
    const handleFocus = () => setCurrentDate(new Date());
    window.addEventListener("focus", handleFocus);
    const timer = setInterval(() => {
      setCurrentDate(new Date());
    }, 30000);
    return () => {
      window.removeEventListener("focus", handleFocus);
      clearInterval(timer);
    };
  }, []);

  const formattedHeaderDate = useMemo(() => {
    return formatIndonesianDate(currentDate);
  }, [currentDate]);

  // Transaction detail modal & edit/delete state
  const [selectedSale, setSelectedSale] = useState<Sale | null>(null);
  const [editingSale, setEditingSale] = useState(false);
  const [confirmDeleteSale, setConfirmDeleteSale] = useState(false);
  const [saleEditDraft, setSaleEditDraft] = useState({
    tanggal: "",
    total: "",
    payment_method: "Tunai",
    notes: "",
    status: "Tercatat"
  });

  const [saving, setSaving] = useState(false);
  const [kulakanList, setKulakanList] = useState<any[]>([]);
  const [masterKulakanPrices, setMasterKulakanPrices] = useState<any[]>([]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [store, kulakanRes] = await Promise.all([
        fetchStore(),
        fetchKulakanStore().catch(() => ({ kulakan: [], masterPrices: [] }))
      ]);
      setProducts(sortProductsByOrder(store.products));
      setSales(store.sales);
      setIsLocked(!store.canEdit);
      setKulakanList(kulakanRes.kulakan || []);
      setMasterKulakanPrices(kulakanRes.masterPrices || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Data gagal dimuat.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Calculations
  const { monthIso } = useMemo(() => getJakartaDateParts(currentDate), [currentDate]);

  const isCancelledSale = (s: Sale) => {
    const st = String(s.status || "").trim().toLowerCase();
    return st === "dibatalkan" || st === "batal" || st === "cancelled" || st === "void";
  };

  const totalMonthRevenue = useMemo(() => {
    const monthSales = sales.filter(s => {
      if (isCancelledSale(s)) return false;
      return getSaleDate(s).startsWith(monthIso);
    });
    return monthSales.reduce((acc, s) => acc + Number(s.total || 0), 0);
  }, [sales, monthIso]);

  const yesterdayRevenue = useMemo(() => {
    const yesterdayIso = getJakartaYesterdayIso(currentDate);
    const yesterdaySales = sales.filter(s => {
      if (isCancelledSale(s)) return false;
      return getSaleDate(s) === yesterdayIso;
    });
    return yesterdaySales.reduce((acc, s) => acc + Number(s.total || 0), 0);
  }, [sales, currentDate]);

  const lowStock = products.filter(p => p.stock <= p.min_stock);
  const sortedSales = useMemo(() => {
    return [...sales].sort((a, b) => {
      const da = getSaleDate(a);
      const db = getSaleDate(b);
      const dateDiff = db.localeCompare(da);
      if (dateDiff !== 0) return dateDiff;
      const ca = a.created_at || "";
      const cb = b.created_at || "";
      if (ca && cb) {
        const cDiff = cb.localeCompare(ca);
        if (cDiff !== 0) return cDiff;
      }
      return (b.urutan || 0) - (a.urutan || 0);
    });
  }, [sales]);

  const filteredSales = useMemo(() => {
    return sortedSales.filter(s => {
      const matchSearch = `${s.invoice_no} ${s.customer_name ?? ""} ${s.notes ?? ""}`.toLowerCase().includes(search.toLowerCase());
      if (!matchSearch) return false;
      if (historyDateFilter) {
        return getSaleDate(s) === historyDateFilter;
      }
      return true;
    });
  }, [sortedSales, search, historyDateFilter]);

  const openNewProduct = () => {
    if (isLocked) {
      openUnlockModal(null, null, "Silakan buka mode pemilik untuk melanjutkan.");
      return;
    }
    setEditingProduct(null);
    setProductDraft({
      name: "",
      sku: "",
      category: "Jamu Cair",
      unit: "BOTOL",
      buy_price: "5000",
      sell_price: "8000",
      stock: "10",
      min_stock: "3"
    });
    setShowProductForm(true);
  };

  const openEditProduct = (p: Product) => {
    if (isLocked) {
      openUnlockModal(null, null, "Silakan buka mode pemilik untuk melanjutkan.");
      return;
    }
    setEditingProduct(p);
    setProductDraft({
      name: p.name,
      sku: p.sku ?? "",
      category: p.category ?? "Jamu Cair",
      unit: p.unit,
      buy_price: String(p.buy_price),
      sell_price: String(p.sell_price),
      stock: String(p.stock),
      min_stock: String(p.min_stock)
    });
    setShowProductForm(true);
  };

  const submitProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await saveProduct({
        ...(editingProduct ? { id: editingProduct.id } : {}),
        ...productDraft,
        buy_price: Number(productDraft.buy_price),
        sell_price: Number(productDraft.sell_price),
        stock: Number(productDraft.stock),
        min_stock: Number(productDraft.min_stock)
      });
      setShowProductForm(false);
      setNotice("Barang berhasil disimpan.");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Barang gagal disimpan.");
    } finally {
      setSaving(false);
    }
  };

  // Quick single stock edit save
  const handleSaveQuickStock = async () => {
    if (!quickStockProduct) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const nextQty = Math.max(0, quickStockVal);
      const nextStatus = nextQty <= quickStockProduct.min_stock ? "Stok menipis" : "Stok aman";
      await recordStocktake(
        { [quickStockProduct.id]: nextQty },
        getTodayIsoDate(),
        { [quickStockProduct.id]: nextStatus }
      );
      setNotice(`Stok ${quickStockProduct.sku || quickStockProduct.name} diperbarui menjadi ${nextQty} ${quickStockProduct.unit}.`);
      setQuickStockProduct(null);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal memperbarui stok.");
    } finally {
      setSaving(false);
    }
  };

  // Open daily batch stock update
  const handleOpenDailyStock = () => {
    if (isLocked) {
      openUnlockModal("dailyStock", null, "Silakan buka mode pemilik untuk melanjutkan.");
      return;
    }
    const draft: Record<string, number | ""> = {};
    const statusDraft: Record<string, string> = {};
    products.forEach(p => {
      draft[p.id] = p.stock;
      statusDraft[p.id] = p.status || (p.stock <= p.min_stock ? "Stok menipis" : "Stok aman");
    });
    setDailyStockDraft(draft);
    setDailyStatusDraft(statusDraft);
    setDailyStockDate(getTodayIsoDate());
    setShowDailyStockModal(true);
  };

  const handleToggleAddSale = () => {
    if (isLocked) {
      openUnlockModal("addSale", null, "Silakan buka mode pemilik untuk melanjutkan.");
      return;
    }
    setShowAddSale(v => !v);
  };

  const handleOpenKulakanInput = () => {
    if (isLocked) {
      openUnlockModal("kulakanInput", null, "Silakan buka mode pemilik untuk melanjutkan.");
      return;
    }
    setShowKulakanInputModal(true);
  };

  // Save daily batch stock update
  const handleSaveDailyStock = async () => {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const itemsToSave: Record<string, number> = {};
      Object.entries(dailyStockDraft).forEach(([pid, val]) => {
        if (val !== "" && val !== undefined) {
          itemsToSave[pid] = Number(val);
        }
      });
      await recordStocktake(itemsToSave, dailyStockDate, dailyStatusDraft);
      setShowDailyStockModal(false);
      setNotice("Stok dagangan harian berhasil diperbarui dan tersimpan di database.");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal memperbarui stok harian.");
    } finally {
      setSaving(false);
    }
  };

  const handleSetup14Variants = async () => {
    if (isLocked) {
      openUnlockModal(null, null, "Silakan buka mode pemilik untuk melanjutkan.");
      return;
    }
    const standardVariants = [
      { sku: "H", name: "Habba", unit: "BOTOL", buy_price: 5000, sell_price: 8000, stock: 10, min_stock: 3 },
      { sku: "KS", name: "Kunyit Sirih", unit: "BOTOL", buy_price: 5000, sell_price: 8000, stock: 12, min_stock: 3 },
      { sku: "SS", name: "Sirih Sereh", unit: "BOTOL", buy_price: 5000, sell_price: 8000, stock: 4, min_stock: 2 },
      { sku: "SP", name: "Sambiloto Pahit", unit: "BOTOL", buy_price: 6000, sell_price: 9000, stock: 10, min_stock: 3 },
      { sku: "M", name: "Mengkudu", unit: "BOTOL", buy_price: 5000, sell_price: 8000, stock: 7, min_stock: 2 },
      { sku: "K", name: "Kencur", unit: "BOTOL", buy_price: 5000, sell_price: 8000, stock: 4, min_stock: 2 },
      { sku: "O", name: "Olahan Temulawak", unit: "BOTOL", buy_price: 5000, sell_price: 8000, stock: 14, min_stock: 3 },
      { sku: "P", name: "Pahit", unit: "BOTOL", buy_price: 5000, sell_price: 8000, stock: 3, min_stock: 2 },
      { sku: "B", name: "Beras Kencur", unit: "BOTOL", buy_price: 5000, sell_price: 8000, stock: 3, min_stock: 2 },
      { sku: "HJ", name: "Herbal Jahe", unit: "BOTOL", buy_price: 6000, sell_price: 9000, stock: 7, min_stock: 2 },
      { sku: "PB", name: "Paitan Bersih", unit: "BOTOL", buy_price: 6000, sell_price: 9000, stock: 5, min_stock: 2 },
      { sku: "PLS", name: "Pegal Linu Super", unit: "BOTOL", buy_price: 6000, sell_price: 9000, stock: 3, min_stock: 2 },
      { sku: "DRT", name: "Darah Tinggi", unit: "BOTOL", buy_price: 7000, sell_price: 10000, stock: 3, min_stock: 2 },
      { sku: "KCM", name: "Kencing Manis", unit: "BOTOL", buy_price: 7000, sell_price: 10000, stock: 2, min_stock: 2 }
    ];

    setSaving(true);
    try {
      let created = 0;
      for (const v of standardVariants) {
        const found = products.find(p => (p.sku || p.code) === v.sku);
        if (!found) {
          await saveProduct(v);
          created++;
        }
      }
      await refresh();
      setNotice(
        created > 0
          ? `${created} varian jamu berhasil ditambahkan. 14 varian jamu herbal lengkap.`
          : "14 varian jamu herbal sudah lengkap dan siap di sistem."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menyiapkan varian jamu.");
    } finally {
      setSaving(false);
    }
  };

  const exportCsv = () => {
    const rows =
      view === "inventory"
        ? [
            ["Kode", "Nama", "Kategori", "Satuan", "Harga beli", "Harga jual", "Stok", "Stok minimum"],
            ...products.map(p => [
              p.sku ?? "",
              p.name,
              p.category ?? "",
              p.unit,
              p.buy_price,
              p.sell_price,
              p.stock,
              p.min_stock
            ])
          ]
        : [
            ["Invoice", "Tanggal", "Keterangan/Pelanggan", "Pembayaran", "Status", "Total"],
            ...sales.map(s => [
              s.invoice_no,
              s.created_at,
              s.customer_name ?? "",
              s.payment_method,
              s.status ?? "Tercatat",
              s.total
            ])
          ];
    const csv = rows.map(r => r.map(v => `"${String(v).replaceAll('"', '""')}"`).join(",")).join("\n");
    const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `jamu-herbal-${view}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const title = nav.find(n => n.id === view)?.label ?? (view === "settings" ? "Pengaturan & cadangan" : "Ringkasan");

  return (
    <div className="app-shell">
      {/* Sidebar */}
      <aside className={`sidebar ${mobileNav ? "sidebar-open" : ""}`}>
        <div className="brand">
          <div className="brand-mark">
            <Sprout size={22} />
          </div>
          <div>
            <strong>Jamu Herbal</strong>
            <span>RUANG USAHA ANDA</span>
          </div>
          <button
            className="icon-btn mobile-close"
            onClick={() => setMobileNav(false)}
            aria-label="Tutup menu"
          >
            <X size={18} />
          </button>
        </div>

        <div className="nav-label">KELOLA TOKO</div>
        <nav>
          {nav.map(item => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                className={`nav-item ${view === item.id ? "active" : ""}`}
                onClick={() => {
                  setView(item.id);
                  setMobileNav(false);
                  setSearch("");
                  setHistoryDateFilter("");
                  setError("");
                }}
              >
                <Icon size={17} />
                <span>{item.label}</span>
                {item.id === "inventory" && lowStock.length > 0 && (
                  <b className="nav-count">{lowStock.length}</b>
                )}
              </button>
            );
          })}
        </nav>

        <div className="sidebar-bottom">
          <div className="sidebar-brand-status">
            <div className={`connection-dot ${isSupabaseConfigured ? "connected" : ""}`} />
            <div>
              <strong>Jamu Herbal</strong>
              <small>Data bersama: penyimpanan online.</small>
            </div>
          </div>
          <button
            className="sidebar-settings-btn"
            onClick={() => {
              setView("settings");
              setMobileNav(false);
            }}
          >
            <Settings size={15} />
            <span>Pengaturan & cadangan</span>
          </button>
        </div>
      </aside>

      {mobileNav && <button className="scrim" aria-label="Tutup navigasi" onClick={() => setMobileNav(false)} />}

      {/* Main Column */}
      <main className="main">
        {/* Topbar */}
        <header className="topbar">
          <div style={{ display: "flex", alignItems: "center" }}>
            <button
              className="icon-btn mobile-menu"
              onClick={() => setMobileNav(true)}
              aria-label="Buka menu"
            >
              <Menu size={20} />
            </button>
            <div className="breadcrumbs">
              <span>TOKO PRIBADI</span>
              <span className="crumb-slash">/</span>
              <strong>{title}</strong>
            </div>
          </div>

          <div className="topbar-right">
            <span className="topbar-date">{formattedHeaderDate}</span>
            <span className="owner-pill">
              {isLocked ? "Mode terkunci" : "Mode pemilik"}
            </span>
            <button
              className={`lock-toggle-btn ${isLocked ? "is-locked" : ""}`}
              onClick={async () => {
                if (isLocked) {
                  openUnlockModal(null, null, "");
                } else {
                  try {
                    await logoutOwnerApi();
                    setIsLocked(true);
                    setShowKulakanInputModal(false);
                    setNotice("Mode pemilik berhasil dikunci.");
                    await refresh();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : "Gagal mengunci sesi.");
                  }
                }
              }}
              title={isLocked ? "Buka mode pemilik" : "Kunci mode pemilik"}
            >
              {isLocked ? <Unlock size={13} /> : <Lock size={13} />}
              <span>{isLocked ? "Buka" : "Kunci"}</span>
            </button>
            <button
              className="icon-btn"
              onClick={() => void refresh()}
              aria-label="Muat ulang data"
              title="Muat ulang data"
            >
              <RefreshCw size={15} />
            </button>
          </div>
        </header>

        {/* Content Section */}
        <section className="page">
          {view === "dashboard" ? (
            /* Ringkasan Header (Matches image_ef8e1140.png) */
            <div className="page-heading">
              <div>
                <p className="eyebrow">CATATAN USAHA</p>
                <h1>Ringkasan toko</h1>
                <p className="subtitle">Semua aktivitas toko Anda, dalam satu tempat.</p>
              </div>
              <button
                className="btn btn-primary"
                onClick={handleToggleAddSale}
              >
                <Plus size={16} /> Catat penjualan
              </button>
            </div>
          ) : view === "history" ? (
            /* Riwayat Transaksi Header (Matches image_bdb14e95.png) */
            <div className="page-heading">
              <div>
                <p className="eyebrow">CATATAN USAHA</p>
                <h1>Riwayat transaksi</h1>
                <p className="subtitle">Telusuri penjualan dan lihat detail setiap transaksi.</p>
              </div>
              <div style={{ display: "flex", gap: 10 }}>
                <button
                  className="btn btn-secondary"
                  onClick={exportCsv}
                  title="Ekspor CSV"
                >
                  <Download size={15} /> Ekspor CSV
                </button>
                <button
                  className="btn btn-primary"
                  onClick={handleToggleAddSale}
                >
                  <Plus size={16} /> Catat penjualan
                </button>
              </div>
            </div>
          ) : view === "inventory" ? (
            /* Barang & Stok Header (Matches image_9f7f6ac4.png) */
            <div className="page-heading">
              <div>
                <p className="eyebrow">CATATAN USAHA</p>
                <h1>Stok jamu herbal</h1>
                <p className="subtitle">
                  Catat jumlah stok yang tersedia dalam BOTOL. Penjualan tidak mengubah stok.
                </p>
              </div>
              <button
                className="btn btn-primary"
                onClick={handleOpenDailyStock}
              >
                Isi stok harian
              </button>
            </div>
          ) : view === "reports" ? (
            /* Laporan Header (Matches image_6ae483cc.png) */
            <div className="page-heading">
              <div>
                <p className="eyebrow">CATATAN USAHA</p>
                <h1>Laporan toko</h1>
                <p className="subtitle">
                  Rekap transaksi dan pergerakan stok pada periode pilihan Anda.
                </p>
              </div>
              <button
                type="button"
                className="report-print-btn"
                onClick={() => window.print()}
              >
                <ArrowUpRight size={14} /> Cetak laporan
              </button>
            </div>
          ) : view === "kulakan" ? (
            /* Kulakan Wisnu Header */
            <div className="page-heading">
              <div>
                <p className="eyebrow">CATATAN USAHA</p>
                <h1>Kulakan Wisnu</h1>
                <p className="subtitle">Kelola catatan kulakan dan pembayaran.</p>
              </div>
              {!isLocked && (
                <button
                  className="btn btn-primary"
                  onClick={handleOpenKulakanInput}
                >
                  <Plus size={16} /> Input kulakan
                </button>
              )}
            </div>
          ) : (
            <div className="page-heading">
              <div>
                <p className="eyebrow">
                  ASIA/JAKARTA · {new Intl.DateTimeFormat("id-ID", { dateStyle: "full" }).format(new Date()).toUpperCase()}
                </p>
                <h1>{title}</h1>
                <p className="subtitle">{pageDescription(view)}</p>
              </div>
            </div>
          )}

          {/* Form Catat Penjualan (Tampil di menu Ringkasan & Riwayat Transaksi saat dibuka) */}
          {showAddSale && (view === "dashboard" || view === "history" || view === "sales") && (
            <div className="catat-penjualan-container">
              <CatatPenjualanForm
                onSuccess={msg => {
                  setNotice(msg);
                  setShowAddSale(false);
                  void refresh();
                }}
                onCancel={() => setShowAddSale(false)}
              />
            </div>
          )}

          {error && (
            <div className="alert alert-error">
              <AlertTriangle size={17} />
              <span>{error}</span>
              <button
                type="button"
                onClick={() => void refresh()}
                style={{
                  fontSize: "11px",
                  fontWeight: 700,
                  textDecoration: "underline",
                  marginRight: 6,
                  color: "#a03c31"
                }}
              >
                Coba lagi
              </button>
              <button onClick={() => setError("")} aria-label="Tutup">
                <X size={15} />
              </button>
            </div>
          )}
          {notice && (
            <div className="alert alert-success">
              <Check size={17} />
              <span>{notice}</span>
              <button onClick={() => setNotice("")} aria-label="Tutup">
                <X size={15} />
              </button>
            </div>
          )}
          {loading && (
            <div className="loading-line">
              <span /> Memuat data terbaru…
            </div>
          )}

          {/* VIEW: DASHBOARD (RINGKASAN) */}
          {view === "dashboard" && (
            <DashboardView
              products={products}
              sales={sales}
              totalMonthRevenue={totalMonthRevenue}
              yesterdayRevenue={yesterdayRevenue}
              currentDate={currentDate}
              formattedHeaderDate={formattedHeaderDate}
              onNavigate={setView}
              onOpenCatatPenjualan={handleToggleAddSale}
              onQuickEditStock={p => {
                if (isLocked) {
                  openUnlockModal("quickStock", p, "Silakan buka mode pemilik untuk melanjutkan.");
                  return;
                }
                setQuickStockProduct(p);
                setQuickStockVal(p.stock);
              }}
              onOpenDailyStock={handleOpenDailyStock}
              onViewSaleDetail={setSelectedSale}
            />
          )}

          {/* VIEW: INVENTORY */}
          {view === "inventory" && (
            <InventoryView
              products={products}
              onSetupVariants={handleSetup14Variants}
              onAddVariant={openNewProduct}
              onEdit={openEditProduct}
            />
          )}

          {/* VIEW: SALES FALLBACK */}
          {view === "sales" && !showAddSale && (
            <div className="catat-penjualan-container">
              <CatatPenjualanForm
                onSuccess={msg => {
                  setNotice(msg);
                  setView("history");
                  void refresh();
                }}
                onCancel={() => setView("dashboard")}
              />
            </div>
          )}

          {/* VIEW: HISTORY */}
          {view === "history" && (
            <HistoryView
              sales={filteredSales}
              search={search}
              setSearch={setSearch}
              filterDate={historyDateFilter}
              setFilterDate={setHistoryDateFilter}
              onViewDetail={setSelectedSale}
            />
          )}

          {/* VIEW: REPORTS */}
          {view === "reports" && (
            <ReportsView
              sales={sales}
              onExport={exportCsv}
              onViewDetail={setSelectedSale}
            />
          )}

          {/* VIEW: SETTINGS */}
          {view === "settings" && (
            <SettingsPageView
              onExport={exportCsv}
              products={products}
              sales={sales}
              configured={isSupabaseConfigured}
            />
          )}

          {/* VIEW: KULAKAN WISNU */}
          {view === "kulakan" && (
            <KulakanWisnuView
              kulakanList={kulakanList}
              isLocked={isLocked}
              onUnlockRequest={() => openUnlockModal(null, null, "Silakan buka mode pemilik untuk melanjutkan.")}
              onRefresh={refresh}
              setNotice={setNotice}
              setError={setError}
              showInputModal={showKulakanInputModal}
              setShowInputModal={setShowKulakanInputModal}
            />
          )}
        </section>

        {/* Footer */}
        <footer className="footer">
          <span>
            <Sprout size={14} /> Jamu Herbal
          </span>
          <span>Kelola usaha dengan lebih teratur</span>
        </footer>
      </main>

      {/* MODAL: Quick Stock Edit for Single Item */}
      {quickStockProduct && (
        <div
          className="modal-backdrop"
          onMouseDown={e => {
            if (e.target === e.currentTarget) setQuickStockProduct(null);
          }}
        >
          <div className="modal">
            <div className="modal-head">
              <div>
                <h2>Perbarui Stok: {quickStockProduct.sku || quickStockProduct.name}</h2>
                <p>{quickStockProduct.name} · Satuan: {quickStockProduct.unit}</p>
              </div>
              <button
                className="icon-btn"
                onClick={() => setQuickStockProduct(null)}
                aria-label="Tutup"
              >
                <X size={17} />
              </button>
            </div>

            <div style={{ padding: "12px 0 20px" }}>
              <label style={{ display: "block", fontSize: "11px", fontWeight: 700, color: "#4f6052", marginBottom: 8 }}>
                Jumlah Stok Tersedia Saat Ini
              </label>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ width: 44, height: 44, fontSize: 18 }}
                  onClick={() => setQuickStockVal(v => Math.max(0, v - 1))}
                >
                  −
                </button>
                <input
                  type="number"
                  min="0"
                  value={quickStockVal}
                  onChange={e => setQuickStockVal(Math.max(0, Number(e.target.value)))}
                  style={{
                    flex: 1,
                    height: 44,
                    fontSize: 22,
                    fontWeight: 800,
                    textAlign: "center",
                    border: "1px solid #dce4da",
                    borderRadius: 8
                  }}
                />
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ width: 44, height: 44, fontSize: 18 }}
                  onClick={() => setQuickStockVal(v => v + 1)}
                >
                  +
                </button>
              </div>
              <p style={{ fontSize: "10px", color: "#8a968b", marginTop: 8 }}>
                Batas minimum peringatan: {quickStockProduct.min_stock} {quickStockProduct.unit}
              </p>
            </div>

            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setQuickStockProduct(null)}
              >
                Batal
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleSaveQuickStock}
              >
                Simpan Stok
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Daily Batch Stock Input ("Isi stok harian") (Matches image_c7cf5b1d.png) */}
      {showDailyStockModal && (
        <div
          className="modal-backdrop"
          onMouseDown={e => {
            if (e.target === e.currentTarget) setShowDailyStockModal(false);
          }}
        >
          <div className="daily-stock-modal">
            <div className="daily-stock-header">
              <h2>Isi stok harian</h2>
              <button
                className="icon-btn"
                onClick={() => setShowDailyStockModal(false)}
                aria-label="Tutup"
              >
                <X size={17} />
              </button>
            </div>

            <div className="daily-stock-body">
              <div className="field-group" style={{ marginBottom: 14 }}>
                <label className="field-label">Tanggal pencatatan</label>
                <input
                  type="date"
                  className="field-input"
                  value={dailyStockDate}
                  onChange={e => setDailyStockDate(e.target.value)}
                />
              </div>

              <p className="daily-stock-instruction">
                Isi sisa stok aktual setiap varian. Kosongkan untuk melewati varian; masukkan 0 jika habis. Satuan default: BOTOL. Masukkan jumlah botol yang tersedia.
              </p>

              <div className="daily-stock-grid">
                {sortProductsByOrder(products).map(p => {
                  const label = `${p.sku || p.code || p.name} (${p.unit})`;
                  const currentVal = dailyStockDraft[p.id];
                  const currentStatus =
                    dailyStatusDraft[p.id] ||
                    (currentVal !== undefined && Number(currentVal) <= p.min_stock
                      ? "Stok menipis"
                      : p.status || "Stok aman");

                  return (
                    <div key={p.id} className="daily-stock-item">
                      <label className="daily-stock-item-label">{label}</label>
                      <input
                        type="number"
                        min="0"
                        className="daily-stock-item-input"
                        placeholder="Jumlah stok tersedia"
                        value={currentVal !== undefined ? currentVal : ""}
                        onChange={e => {
                          const val = e.target.value === "" ? "" : Math.max(0, parseInt(e.target.value) || 0);
                          setDailyStockDraft(prev => ({ ...prev, [p.id]: val }));
                        }}
                      />
                      <label className="daily-stock-status-label">Status stok</label>
                      <select
                        className="daily-stock-select"
                        value={currentStatus}
                        onChange={e => {
                          const val = e.target.value;
                          setDailyStatusDraft(prev => ({ ...prev, [p.id]: val }));
                        }}
                      >
                        <option value="Stok aman">Stok aman</option>
                        <option value="Stok menipis">Stok menipis</option>
                      </select>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="daily-stock-footer">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setShowDailyStockModal(false)}
              >
                Batal
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleSaveDailyStock}
                disabled={saving}
              >
                {saving ? "Menyimpan…" : "Simpan stok harian"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Detail Transaksi */}
      {selectedSale && (
        <div
          className="modal-backdrop"
          onMouseDown={e => {
            if (e.target === e.currentTarget) {
              setSelectedSale(null);
              setEditingSale(false);
              setConfirmDeleteSale(false);
            }
          }}
        >
          <div className="modal">
            <div className="modal-head">
              <div>
                <p className="eyebrow">RINCIAN TRANSAKSI</p>
                <h2>{selectedSale.invoice_no}</h2>
                <p>{formatSaleTimestamp(selectedSale)}</p>
              </div>
              <button
                className="icon-btn"
                onClick={() => {
                  setSelectedSale(null);
                  setEditingSale(false);
                  setConfirmDeleteSale(false);
                }}
                aria-label="Tutup"
              >
                <X size={17} />
              </button>
            </div>

            {!editingSale ? (
              <>
                <div style={{ background: "#f8faf7", border: "1px solid #e7eee5", borderRadius: 8, padding: 16, marginBottom: 16 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8, fontSize: "12px" }}>
                    <span style={{ color: "#7a887b" }}>Tanggal Transaksi</span>
                    <strong>{getSaleDate(selectedSale) || "—"}</strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8, fontSize: "12px" }}>
                    <span style={{ color: "#7a887b" }}>Keterangan / Pelanggan</span>
                    <strong>{selectedSale.customer_name || "Pendapatan jamu"}</strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8, fontSize: "12px" }}>
                    <span style={{ color: "#7a887b" }}>Metode Pembayaran</span>
                    <span className="trx-status-pill">{selectedSale.payment_method}</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8, fontSize: "12px" }}>
                    <span style={{ color: "#7a887b" }}>Status Transaksi</span>
                    <span className="trx-status-pill">{selectedSale.status || "Tercatat"}</span>
                  </div>
                  {selectedSale.notes && (
                    <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8, fontSize: "12px" }}>
                      <span style={{ color: "#7a887b" }}>Catatan</span>
                      <span>{selectedSale.notes}</span>
                    </div>
                  )}
                  <div style={{ display: "flex", justifyContent: "space-between", marginTop: 12, paddingTop: 10, borderTop: "1px solid #e1e9df" }}>
                    <span style={{ fontSize: "13px", fontWeight: 700, color: "#253628" }}>Total Transaksi</span>
                    <strong style={{ fontSize: "18px", color: "#255333" }}>{money(selectedSale.total)}</strong>
                  </div>
                </div>

                {confirmDeleteSale && (
                  <div className="alert alert-error" style={{ marginBottom: 14, justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                    <span style={{ fontSize: "12px" }}>Hapus permanen transaksi {selectedSale.invoice_no}?</span>
                    <div style={{ display: "flex", gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ padding: "5px 10px", fontSize: "11px" }}
                        onClick={() => setConfirmDeleteSale(false)}
                        disabled={saving}
                      >
                        Batal
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary"
                        style={{ padding: "5px 10px", fontSize: "11px", background: "#b42318", borderColor: "#b42318" }}
                        disabled={saving}
                        onClick={async () => {
                          setSaving(true);
                          setError("");
                          try {
                            await deleteSale(selectedSale.id);
                            setNotice(`Transaksi ${selectedSale.invoice_no} berhasil dihapus.`);
                            setSelectedSale(null);
                            setConfirmDeleteSale(false);
                            await refresh();
                          } catch (err) {
                            setError(err instanceof Error ? err.message : "Gagal menghapus transaksi.");
                          } finally {
                            setSaving(false);
                          }
                        }}
                      >
                        {saving ? "Menghapus…" : "Ya, Hapus"}
                      </button>
                    </div>
                  </div>
                )}

                <div className="modal-actions" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        if (isLocked) {
                          openUnlockModal(null, null, "Silakan buka mode pemilik untuk melanjutkan.");
                          return;
                        }
                        setConfirmDeleteSale(false);
                        setSaleEditDraft({
                          tanggal: getSaleDate(selectedSale) || getTodayIsoDate(),
                          total: String(selectedSale.total || 0),
                          payment_method: selectedSale.payment_method || "Tunai",
                          notes: selectedSale.notes || selectedSale.customer_name || "",
                          status: selectedSale.status || "Tercatat"
                        });
                        setEditingSale(true);
                      }}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ color: "#b42318" }}
                      onClick={() => {
                        if (isLocked) {
                          openUnlockModal(null, null, "Silakan buka mode pemilik untuk melanjutkan.");
                          return;
                        }
                        setConfirmDeleteSale(v => !v);
                      }}
                    >
                      <Trash2 size={14} /> Hapus
                    </button>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      setSelectedSale(null);
                      setEditingSale(false);
                      setConfirmDeleteSale(false);
                    }}
                  >
                    Tutup
                  </button>
                </div>
              </>
            ) : (
              <form
                onSubmit={async e => {
                  e.preventDefault();
                  const numTotal = Number(saleEditDraft.total);
                  if (!Number.isFinite(numTotal) || numTotal < 0) {
                    setError("Nominal total transaksi tidak valid.");
                    return;
                  }
                  setSaving(true);
                  setError("");
                  try {
                    await updateSale({
                      id: selectedSale.id,
                      tanggal: saleEditDraft.tanggal,
                      total: numTotal,
                      payment_method: saleEditDraft.payment_method,
                      notes: saleEditDraft.notes.trim(),
                      customer_name: saleEditDraft.notes.trim() || "Pendapatan jamu",
                      status: saleEditDraft.status
                    });
                    setNotice(`Transaksi ${selectedSale.invoice_no} berhasil diperbarui.`);
                    setEditingSale(false);
                    setSelectedSale(null);
                    await refresh();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : "Gagal memperbarui transaksi.");
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                <div className="form-grid" style={{ marginBottom: 16 }}>
                  <label>
                    Tanggal transaksi
                    <input
                      type="date"
                      required
                      value={saleEditDraft.tanggal}
                      onChange={e => setSaleEditDraft(d => ({ ...d, tanggal: e.target.value }))}
                    />
                  </label>
                  <label>
                    Total (Rp)
                    <input
                      type="number"
                      min="0"
                      required
                      value={saleEditDraft.total}
                      onChange={e => setSaleEditDraft(d => ({ ...d, total: e.target.value }))}
                    />
                  </label>
                  <label>
                    Metode pembayaran
                    <select
                      value={saleEditDraft.payment_method}
                      onChange={e => setSaleEditDraft(d => ({ ...d, payment_method: e.target.value }))}
                    >
                      <option value="Tunai">Tunai</option>
                      <option value="QRIS">QRIS</option>
                      <option value="Transfer">Transfer</option>
                    </select>
                  </label>
                  <label>
                    Status
                    <select
                      value={saleEditDraft.status}
                      onChange={e => setSaleEditDraft(d => ({ ...d, status: e.target.value }))}
                    >
                      <option value="Tercatat">Tercatat</option>
                      <option value="Dibatalkan">Dibatalkan</option>
                    </select>
                  </label>
                  <label className="span-2">
                    Catatan / Keterangan
                    <input
                      type="text"
                      value={saleEditDraft.notes}
                      onChange={e => setSaleEditDraft(d => ({ ...d, notes: e.target.value }))}
                      placeholder="Contoh: Pendapatan jamu"
                    />
                  </label>
                </div>

                <div className="modal-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setEditingSale(false)}
                    disabled={saving}
                  >
                    Batal
                  </button>
                  <button type="submit" className="btn btn-primary" disabled={saving}>
                    {saving ? "Menyimpan…" : "Simpan Perubahan"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* MODAL: Full Product Create / Edit Form */}
      {showProductForm && (
        <div
          className="modal-backdrop"
          onMouseDown={e => {
            if (e.target === e.currentTarget) setShowProductForm(false);
          }}
        >
          <form className="modal" onSubmit={submitProduct}>
            <div className="modal-head">
              <div>
                <span className="eyebrow">INVENTARIS</span>
                <h2>{editingProduct ? "Edit Barang" : "Tambah Barang Baru"}</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setShowProductForm(false)}
                aria-label="Tutup"
              >
                <X size={17} />
              </button>
            </div>
            <div className="form-grid">
              <label className="span-2">
                Nama barang
                <input
                  required
                  value={productDraft.name}
                  onChange={e => setProductDraft({ ...productDraft, name: e.target.value })}
                  placeholder="Contoh: Beras Kencur"
                />
              </label>
              <label>
                Kode / Inisial (SKU)
                <input
                  value={productDraft.sku}
                  onChange={e => setProductDraft({ ...productDraft, sku: e.target.value })}
                  placeholder="Contoh: B, KS, H"
                />
              </label>
              <label>
                Kategori
                <select
                  value={productDraft.category}
                  onChange={e => setProductDraft({ ...productDraft, category: e.target.value })}
                >
                  <option>Jamu Cair</option>
                  <option>Herbal</option>
                  <option>Bubuk</option>
                  <option>Lainnya</option>
                </select>
              </label>
              <label>
                Satuan
                <input
                  value={productDraft.unit}
                  onChange={e => setProductDraft({ ...productDraft, unit: e.target.value })}
                  required
                />
              </label>
              <label>
                Stok awal
                <input
                  type="number"
                  min="0"
                  value={productDraft.stock}
                  onChange={e => setProductDraft({ ...productDraft, stock: e.target.value })}
                  required
                />
              </label>
              <label>
                Harga beli (Rp)
                <input
                  type="number"
                  min="0"
                  value={productDraft.buy_price}
                  onChange={e => setProductDraft({ ...productDraft, buy_price: e.target.value })}
                  required
                />
              </label>
              <label>
                Harga jual (Rp)
                <input
                  type="number"
                  min="0"
                  value={productDraft.sell_price}
                  onChange={e => setProductDraft({ ...productDraft, sell_price: e.target.value })}
                  required
                />
              </label>
              <label className="span-2">
                Batas minimum stok aman
                <input
                  type="number"
                  min="0"
                  value={productDraft.min_stock}
                  onChange={e => setProductDraft({ ...productDraft, min_stock: e.target.value })}
                  required
                />
              </label>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setShowProductForm(false)}
              >
                Batal
              </button>
              <button className="btn btn-primary" disabled={saving}>
                {saving ? "Menyimpan…" : "Simpan Barang"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Buka Mode Pemilik */}
      {showUnlockModal && (
        <div
          className="modal-backdrop"
          onMouseDown={e => {
            if (e.target === e.currentTarget && !unlocking) closeUnlockModal();
          }}
        >
          <div className="modal" style={{ maxWidth: 420 }}>
            <div className="modal-head">
              <div>
                <p className="eyebrow">AKSES PEMILIK TOKO</p>
                <h2>Buka Mode Pemilik</h2>
                <p>Masukkan kode akses untuk mengelola transaksi dan stok barang.</p>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={closeUnlockModal}
                aria-label="Tutup"
                disabled={unlocking}
              >
                <X size={17} />
              </button>
            </div>

            <form
              onSubmit={async e => {
                e.preventDefault();
                const trimmed = unlockCode.trim();
                if (!trimmed) return;
                setUnlocking(true);
                setUnlockError("");
                try {
                  await authenticateOwnerApi(trimmed);
                  setIsLocked(false);
                  setShowUnlockModal(false);
                  setUnlockCode("");
                  setShowUnlockPassword(false);
                  setNotice("Mode pemilik berhasil dibuka.");
                  await refresh();

                  // Langsung masuk ke form yang dituju pengguna
                  if (pendingAction === "addSale") {
                    setShowAddSale(true);
                  } else if (pendingAction === "dailyStock") {
                    const draft: Record<string, number | ""> = {};
                    const statusDraft: Record<string, string> = {};
                    products.forEach(p => {
                      draft[p.id] = p.stock;
                      statusDraft[p.id] = p.status || (p.stock <= p.min_stock ? "Stok menipis" : "Stok aman");
                    });
                    setDailyStockDraft(draft);
                    setDailyStatusDraft(statusDraft);
                    setDailyStockDate(getTodayIsoDate());
                    setShowDailyStockModal(true);
                  } else if (pendingAction === "quickStock" && pendingProduct) {
                    setQuickStockProduct(pendingProduct);
                    setQuickStockVal(pendingProduct.stock);
                  } else if (pendingAction === "kulakanInput") {
                    setShowKulakanInputModal(true);
                  }
                  setPendingAction(null);
                  setPendingProduct(null);
                } catch (err) {
                  setUnlockError(
                    err instanceof Error && err.message
                      ? err.message
                      : "Kode akses tidak valid. Silakan coba kembali."
                  );
                } finally {
                  setUnlocking(false);
                }
              }}
              style={{ padding: "16px 20px 20px" }}
            >
              <div className="field-group" style={{ marginBottom: 16 }}>
                <label
                  htmlFor="owner-access-code-input"
                  className="field-label"
                  style={{ fontWeight: 700, marginBottom: 8, display: "block" }}
                >
                  Kode akses pemilik
                </label>
                <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
                  <input
                    id="owner-access-code-input"
                    type={showUnlockPassword ? "text" : "password"}
                    className="field-input"
                    placeholder="Masukkan kode akses"
                    autoComplete="off"
                    value={unlockCode}
                    onChange={e => setUnlockCode(e.target.value)}
                    autoFocus
                    style={{
                      fontSize: 15,
                      fontWeight: 600,
                      width: "100%",
                      paddingRight: 42
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowUnlockPassword(v => !v)}
                    aria-label={showUnlockPassword ? "Sembunyikan kode akses" : "Tampilkan kode akses"}
                    title={showUnlockPassword ? "Sembunyikan kode akses" : "Tampilkan kode akses"}
                    style={{
                      position: "absolute",
                      right: 8,
                      background: "transparent",
                      border: "none",
                      padding: 6,
                      cursor: "pointer",
                      color: "#5b6d5e",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center"
                    }}
                  >
                    {showUnlockPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
              </div>

              {unlockError && (
                <div className="alert alert-error" style={{ marginBottom: 16, fontSize: "11.5px" }}>
                  <AlertTriangle size={15} />
                  <span>{unlockError}</span>
                </div>
              )}

              <div className="modal-actions" style={{ padding: 0 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={closeUnlockModal}
                  disabled={unlocking}
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={unlocking || !unlockCode.trim()}
                >
                  {unlocking ? "Memverifikasi…" : "Buka Mode Pemilik"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function pageDescription(view: ViewName) {
  return ({
    sales: "Catat penjualan baru dan perbarui stok secara otomatis.",
    inventory: "Kelola daftar barang, harga, dan jumlah stok.",
    history: "Temukan kembali transaksi yang pernah dicatat.",
    reports: "Lihat ringkasan usaha dan ekspor data untuk pembukuan.",
    settings: "Status integrasi, ekspor data, dan petunjuk konfigurasi.",
    kulakan: "Sistem pencatatan kulakan dan pembayaran tagihan independen.",
    dashboard: ""
  })[view];
}

/* =========================================================================
   CATAT PENJUALAN FORM (Matches image_5b72f1ca.png)
   ========================================================================= */

function CatatPenjualanForm({
  onSuccess,
  onCancel
}: {
  onSuccess: (msg: string) => void;
  onCancel?: () => void;
}) {
  const [tanggal, setTanggal] = useState(() => getTodayIsoDate());
  const [amount, setAmount] = useState("");
  const [catatan, setCatatan] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    const num = Number(amount);
    if (isNaN(num) || num <= 0) {
      setFormError("Masukkan jumlah pendapatan yang valid (lebih dari 0).");
      return;
    }
    setSaving(true);
    try {
      await createSale({
        total: num,
        date: tanggal,
        tanggal: tanggal,
        customer_name: catatan.trim() || "Pendapatan jamu",
        notes: catatan.trim() || "Pendapatan transaksi jamu",
        payment_method: "Tunai",
        items: []
      });
      setAmount("");
      setCatatan("");
      onSuccess(`Pendapatan transaksi sebesar ${money(num)} berhasil dicatat.`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Gagal menyimpan pendapatan.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="catat-penjualan-card">
      <div className="catat-penjualan-header">
        <p className="eyebrow">CATATAN USAHA</p>
        <h2>Catat penjualan</h2>
        <p className="subtitle">
          Catat pendapatan transaksi jamu. Tidak perlu memasukkan campuran varian.
        </p>
      </div>

      {formError && (
        <div className="alert alert-error" style={{ marginBottom: 16 }}>
          <AlertTriangle size={15} />
          <span>{formError}</span>
        </div>
      )}

      <form onSubmit={handleSubmit}>
        <div className="catat-form-grid">
          <div className="field-group">
            <label className="field-label">Tanggal transaksi</label>
            <input
              type="date"
              className="field-input"
              value={tanggal}
              onChange={e => setTanggal(e.target.value)}
              required
            />
          </div>
          <div className="field-group">
            <label className="field-label">Pendapatan (Rp)</label>
            <input
              type="number"
              className="field-input"
              value={amount}
              onChange={e => setAmount(e.target.value)}
              placeholder="Contoh: 10000"
              min="1"
              required
            />
          </div>
        </div>

        <div className="field-group" style={{ marginTop: 16 }}>
          <label className="field-label">Catatan (opsional)</label>
          <input
            type="text"
            className="field-input"
            value={catatan}
            onChange={e => setCatatan(e.target.value)}
            placeholder="Contoh: Jamu campur 200 ml"
          />
        </div>

        <div className="catat-info-notice">
          Stok tidak berkurang saat transaksi disimpan. Perbarui sisa stok melalui menu Barang & stok.
        </div>

        <div className="catat-form-actions">
          {onCancel && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onCancel}
              disabled={saving}
            >
              Batal
            </button>
          )}
          <button
            type="submit"
            className="btn-simpan-pendapatan"
            disabled={saving}
          >
            {saving ? "Menyimpan…" : "Simpan pendapatan"}
          </button>
        </div>
      </form>
    </div>
  );
}

/* =========================================================================
   RINGKASAN (DASHBOARD) VIEW - EXACTLY MATCHING USER SCREENSHOT
   ========================================================================= */

function DashboardView({
  products,
  sales,
  totalMonthRevenue,
  yesterdayRevenue,
  currentDate,
  formattedHeaderDate,
  onNavigate,
  onOpenCatatPenjualan,
  onQuickEditStock,
  onOpenDailyStock,
  onViewSaleDetail
}: {
  products: Product[];
  sales: Sale[];
  totalMonthRevenue: number;
  yesterdayRevenue: number;
  currentDate: Date;
  formattedHeaderDate: string;
  onNavigate: (v: ViewName) => void;
  onOpenCatatPenjualan?: () => void;
  onQuickEditStock: (p: Product) => void;
  onOpenDailyStock: () => void;
  onViewSaleDetail: (s: Sale) => void;
}) {
  const [hoveredBarIndex, setHoveredBarIndex] = useState<number | null>(null);
  const { monthRangeLabelShort, isoDate: todayIso } = useMemo(() => getJakartaDateParts(currentDate), [currentDate]);

  // 7-day trailing data dynamically calculated relative to Asia/Jakarta currentDate
  const chartDays = useMemo(() => {
    const { year, month, day } = getJakartaDateParts(currentDate);
    const monthShorts = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(Date.UTC(year, month - 1, day - i));
      const yStr = d.getUTCFullYear();
      const mNum = d.getUTCMonth() + 1;
      const mStr = String(mNum).padStart(2, "0");
      const dNum = d.getUTCDate();
      const dStr = String(dNum).padStart(2, "0");
      const key = `${yStr}-${mStr}-${dStr}`;
      const label = `${dStr}/${mStr}`;
      const dateText = `${dNum} ${monthShorts[mNum - 1]} ${yStr}`;

      const daySales = sales.filter(s => {
        const st = String(s.status || "").trim().toLowerCase();
        const cancelled = st === "dibatalkan" || st === "batal" || st === "cancelled" || st === "void";
        return getSaleDate(s) === key && !cancelled;
      });
      const actualAmt = daySales.reduce((sum, s) => sum + Number(s.total || 0), 0);
      days.push({
        key,
        label,
        date: dateText,
        amount: actualAmt
      });
    }
    return days;
  }, [sales, currentDate]);

  const todayRevenue = useMemo(() => {
    const todaySales = sales.filter(s => {
      const st = String(s.status || "").trim().toLowerCase();
      const cancelled = st === "dibatalkan" || st === "batal" || st === "cancelled" || st === "void";
      return getSaleDate(s) === todayIso && !cancelled;
    });
    return todaySales.reduce((acc, s) => acc + Number(s.total || 0), 0);
  }, [sales, todayIso]);

  const total7Days = chartDays.reduce((sum, d) => sum + d.amount, 0);
  const maxBarAmount = Math.max(...chartDays.map(d => d.amount), 500000);

  // Latest 5 transactions matching the screenshot
  const recentSales = sales.slice(0, 5);

  return (
    <>
      {/* 1. Welcome Dark Forest Green Hero Banner */}
      <section className="welcome-banner">
        <div className="banner-content">
          <p className="banner-eyebrow">SELAMAT DATANG DI JAMU HERBAL</p>
          <h2 className="banner-title">Semoga Usaha ini Selalu Dalam Keberkahan</h2>
          <div className="banner-desc">
            <p>Pantau penjualan dan persediaan hari ini.</p>
            <p>Lebih mudah mencatat, lebih tenang mengelola toko.</p>
          </div>
          <div className="banner-badge-pill">
            <span className="banner-badge-dot" />
            <span>Tersimpan online · data bersama</span>
          </div>
        </div>

        {/* Vector Ledger Art Watermark */}
        <div className="banner-watermark" aria-hidden="true">
          <svg width="140" height="140" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2">
            <path d="M4 4v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8.342a2 2 0 0 0-.602-1.43l-4.44-4.342A2 2 0 0 0 13.56 2H6a2 2 0 0 0-2 2z" />
            <path d="M14 2v6h6" />
            <path d="M8 12h8" />
            <path d="M8 16h6" />
            <path d="M8 8h2" />
          </svg>
        </div>
      </section>

      {/* 2. Top Metric Cards (3 cards side-by-side) */}
      <section className="metrics-row">
        <div className="metric-box" onClick={() => onNavigate("history")}>
          <div className="metric-box-head">
            <span>Pendapatan hari ini</span>
            <ArrowUpRight size={14} className="metric-box-arrow" />
          </div>
          <div className="metric-box-value">{money(todayRevenue)}</div>
          <div className="metric-box-sub">{formattedHeaderDate}</div>
        </div>

        <div className="metric-box" onClick={() => onNavigate("reports")}>
          <div className="metric-box-head">
            <span>Total penjualan bulan ini</span>
            <ArrowUpRight size={14} className="metric-box-arrow" />
          </div>
          <div className="metric-box-value">{money(totalMonthRevenue)}</div>
          <div className="metric-box-sub">{monthRangeLabelShort}</div>
        </div>

        <div className="metric-box" onClick={() => onNavigate("history")}>
          <div className="metric-box-head">
            <span>Penjualan kemarin</span>
            <ArrowUpRight size={14} className="metric-box-arrow" />
          </div>
          <div className="metric-box-value">{money(yesterdayRevenue)}</div>
          <div className="metric-box-sub">Total pendapatan hari sebelumnya</div>
        </div>
      </section>

      {/* 3. Section: Stok dagangan hari ini */}
      <section className="stock-section">
        <div className="stock-section-head">
          <div>
            <h2>Stok dagangan hari ini</h2>
            <p>Input stok terakhir hari ini · Asia/Jakarta</p>
          </div>
          <button className="stock-section-link" onClick={onOpenDailyStock}>
            <span>Isi stok harian</span>
            <span>→</span>
          </button>
        </div>

        {/* 15 Stock Cards Grid */}
        {products.length > 0 ? (
          <div className="stock-grid">
            {sortProductsByOrder(products).map(p => {
              const isWarning = p.stock <= p.min_stock;
              const statusText = p.status || (isWarning ? "Stok menipis" : "Stok aman");
              const statusClass = statusText.toLowerCase().includes("menipis") || isWarning ? "warning" : "safe";
              return (
                <div className={`stock-card ${statusClass}`} key={p.id}>
                  <div className="stock-card-top">
                    <span className="stock-card-code" title={p.name}>
                      {p.sku || p.name}
                    </span>
                    <span className={`stock-status-pill ${statusClass}`}>
                      {statusText}
                    </span>
                  </div>
                  <div className="stock-card-body">
                    <span className="stock-card-number">{p.stock}</span>
                    <span className="stock-card-unit">{p.unit}</span>
                  </div>
                  <div className="stock-card-foot">
                    <span className="stock-card-date">
                      {p.last_updated || todayIso}
                    </span>
                    <button
                      className="stock-card-edit-btn"
                      onClick={() => onQuickEditStock(p)}
                    >
                      Edit ↗
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div style={{ textAlign: "center", padding: "24px 16px", color: "#8a968b", fontSize: "12px", background: "#ffffff", border: "1px solid #e4eae2", borderRadius: 12 }}>
            Belum ada data stok produk yang dimuat.
          </div>
        )}
      </section>

      {/* 4. Two Columns: Penjualan 7 hari terakhir & Mulai dari sini */}
      <section className="mid-split-grid">
        {/* Left Column: Penjualan 7 hari terakhir */}
        <div className="panel">
          <div className="panel-heading">
            <div>
              <h2>Penjualan 7 hari terakhir</h2>
              <p>Gambaran omzet harian toko Anda</p>
            </div>
            <span className="chart-tag">7 hari</span>
          </div>

          <div className="chart-container">
            <div className="chart-bars-row">
              {chartDays.map((d, idx) => {
                const heightPercent = d.amount > 0 ? Math.max(12, Math.round((d.amount / maxBarAmount) * 100)) : 4;
                const isHovered = hoveredBarIndex === idx;
                return (
                  <div
                    key={d.label}
                    className={`chart-bar-col ${isHovered ? "active" : ""}`}
                    onMouseEnter={() => setHoveredBarIndex(idx)}
                    onMouseLeave={() => setHoveredBarIndex(null)}
                  >
                    {isHovered && (
                      <div className="chart-tooltip">
                        <strong>{d.date}</strong>: {money(d.amount)}
                      </div>
                    )}
                    <div
                      className="chart-bar-fill"
                      style={{ height: `${heightPercent}%` }}
                    />
                  </div>
                );
              })}
            </div>
            <div className="chart-x-labels">
              {chartDays.map(d => (
                <span className="chart-x-label" key={d.label}>
                  {d.label}
                </span>
              ))}
            </div>
          </div>

          <div className="panel-footer-note">
            <span>Total 7 hari: </span>
            <strong>{money(total7Days)}</strong>
            <span> · Arahkan kursor ke batang untuk rincian</span>
          </div>
        </div>

        {/* Right Column: Mulai dari sini */}
        <div className="panel">
          <div className="panel-heading">
            <div>
              <h2>Mulai dari sini</h2>
              <p>Langkah kecil untuk catatan yang rapi</p>
            </div>
          </div>

          <div className="action-items-list">
            <button className="action-item-row" onClick={() => onNavigate("inventory")}>
              <div className="action-item-icon">
                <Package size={17} />
              </div>
              <div className="action-item-text">
                <strong>Kelola barang</strong>
                <small>Isi sisa stok dalam BOTOL</small>
              </div>
              <ArrowUpRight size={15} className="action-item-arrow" />
            </button>

            <button
              className="action-item-row"
              onClick={() => (onOpenCatatPenjualan ? onOpenCatatPenjualan() : onNavigate("history"))}
            >
              <div className="action-item-icon">
                <Plus size={17} />
              </div>
              <div className="action-item-text">
                <strong>Catat penjualan</strong>
                <small>Input pendapatan transaksi</small>
              </div>
              <ArrowUpRight size={15} className="action-item-arrow" />
            </button>

            <button className="action-item-row" onClick={() => onNavigate("reports")}>
              <div className="action-item-icon">
                <FileText size={17} />
              </div>
              <div className="action-item-text">
                <strong>Lihat laporan</strong>
                <small>Rekap harian atau bulanan</small>
              </div>
              <ArrowUpRight size={15} className="action-item-arrow" />
            </button>
          </div>

          <div className="panel-footer-bullet">
            • Unduh cadangan secara berkala melalui Pengaturan agar catatan tetap aman.
          </div>
        </div>
      </section>

      {/* 5. Bottom Section: Transaksi terbaru */}
      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2>Transaksi terbaru</h2>
            <p>Aktivitas terakhir yang Anda catat</p>
          </div>
          <button className="text-btn" onClick={() => onNavigate("history")}>
            Lihat semua →
          </button>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>TRANSAKSI</th>
                <th>TANGGAL</th>
                <th>STATUS</th>
                <th style={{ textAlign: "right" }}>TOTAL</th>
              </tr>
            </thead>
            <tbody>
              {recentSales.length > 0 ? (
                recentSales.map(s => {
                  const dateText = formatSaleDisplayDate(s);

                  return (
                    <tr key={s.id}>
                      <td className="trx-code-col">
                        <strong>{s.invoice_no}</strong>
                        <small>{s.customer_name || "Pendapatan jamu"}</small>
                      </td>
                      <td>{dateText}</td>
                      <td>
                        <span className="trx-status-pill">{s.status || "Tercatat"}</span>
                      </td>
                      <td className="trx-total-cell">
                        <div className="trx-total-wrap">
                          <span className="trx-amount">{money(s.total)}</span>
                          <button
                            className="trx-detail-btn"
                            onClick={() => onViewSaleDetail(s)}
                          >
                            Detail ↗
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={4} style={{ textAlign: "center", padding: "24px 16px", color: "#8a968b" }}>
                    Belum ada transaksi yang tercatat.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

/* =========================================================================
   INVENTORY VIEW
   ========================================================================= */

function InventoryView({
  products,
  onSetupVariants,
  onAddVariant,
  onEdit
}: {
  products: Product[];
  onSetupVariants: () => void;
  onAddVariant: () => void;
  onEdit: (p: Product) => void;
}) {
  return (
    <section className="inventory-panel">
      <div className="inventory-actions-bar">
        <button
          type="button"
          className="btn-variant-pill"
          onClick={onSetupVariants}
        >
          Siapkan 14 varian jamu
        </button>
        <button
          type="button"
          className="btn-variant-pill"
          onClick={onAddVariant}
        >
          + Tambah varian
        </button>
      </div>

      {products.length > 0 ? (
        <div className="inventory-stock-grid">
          {sortProductsByOrder(products).map(p => {
            const isWarning = p.stock <= p.min_stock;
            const statusText = p.status || (isWarning ? "Stok menipis" : "Stok aman");
            const statusClass = statusText.toLowerCase().includes("menipis") || isWarning ? "warning" : "safe";
            const displayCode = p.sku || p.code || p.name;
            const displayDate = p.last_updated || getTodayIsoDate();

            return (
              <div key={p.id} className={`inv-stock-card ${statusClass}`}>
                <div className="inv-card-header">
                  <span className="inv-card-code" title={p.name}>
                    {displayCode === "MADU LANANG" ? (
                      <>
                        MADU<br />LANANG
                      </>
                    ) : (
                      displayCode
                    )}
                  </span>
                  <span className={`inv-status-pill ${statusClass}`}>
                    {statusText}
                  </span>
                </div>
                <div className="inv-card-body">
                  <span className="inv-card-qty">{p.stock}</span>
                  <span className="inv-card-unit">{p.unit}</span>
                </div>
                <div className="inv-card-footer">
                  <span className="inv-card-date">{displayDate}</span>
                  <button
                    type="button"
                    className="inv-edit-link"
                    onClick={() => onEdit(p)}
                  >
                    Edit ↗
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div style={{ textAlign: "center", padding: "32px 16px", color: "#8a968b", fontSize: "12px" }}>
          Belum ada data barang atau stok yang dimuat.
        </div>
      )}
    </section>
  );
}



/* =========================================================================
   HISTORY VIEW
   ========================================================================= */

function HistoryView({
  sales,
  search,
  setSearch,
  filterDate,
  setFilterDate,
  onViewDetail
}: {
  sales: Sale[];
  search: string;
  setSearch: (s: string) => void;
  filterDate: string;
  setFilterDate: (d: string) => void;
  onViewDetail: (s: Sale) => void;
}) {
  return (
    <section className="panel">
      <div className="toolbar">
        <div className="toolbar-filters">
          <div className="searchbox" style={{ flex: 1, maxWidth: 500 }}>
            <Search size={16} />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Cari nomor, barang, atau catatan..."
            />
          </div>
          <input
            type="date"
            className="toolbar-date-input"
            value={filterDate}
            onChange={e => setFilterDate(e.target.value)}
            title="Filter tanggal transaksi"
          />
          <button
            type="button"
            className="toolbar-btn"
            onClick={() => setFilterDate("")}
          >
            Semua tanggal
          </button>
        </div>
        <span style={{ fontSize: "11px", color: "#8a968b", whiteSpace: "nowrap" }}>
          {sales.length} transaksi
        </span>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>TRANSAKSI</th>
              <th>TANGGAL</th>
              <th>STATUS</th>
              <th style={{ textAlign: "right" }}>TOTAL</th>
            </tr>
          </thead>
          <tbody>
            {sales.length > 0 ? (
              sales.map(s => {
                const dateText = formatSaleDisplayDate(s);

                return (
                  <tr key={s.id}>
                    <td className="trx-code-col">
                      <strong>{s.invoice_no}</strong>
                      <small style={{ display: "block", color: "#8a968b", marginTop: 2, fontSize: "11px" }}>
                        {s.customer_name || s.notes || "Pendapatan jamu"}
                      </small>
                    </td>
                    <td>{dateText}</td>
                    <td>
                      <span className="trx-status-pill">{s.status || "Tercatat"}</span>
                    </td>
                    <td className="trx-total-cell">
                      <div className="trx-total-wrap">
                        <span className="trx-amount">{money(s.total)}</span>
                        <button className="trx-detail-btn" onClick={() => onViewDetail(s)}>
                          Detail ↗
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            ) : (
              <tr>
                <td colSpan={4} style={{ textAlign: "center", padding: "30px 20px", color: "#8a968b" }}>
                  Tidak ada transaksi yang sesuai.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/* =========================================================================
   REPORTS VIEW
   ========================================================================= */



function ReportsView({
  sales,
  onExport,
  onViewDetail
}: {
  sales: Sale[];
  onExport: () => void;
  onViewDetail: (s: Sale) => void;
}) {
  const todayIso = useMemo(() => getTodayIsoDate(), []);
  const todayMonth = useMemo(() => todayIso.slice(0, 7), [todayIso]);

  const [periodMode, setPeriodMode] = useState<"daily" | "monthly">("monthly");
  const [selectedMonth, setSelectedMonth] = useState<string>(todayMonth);

  const latestDate = useMemo(() => {
    for (const s of sales) {
      const d = getSaleDate(s);
      if (d) return d;
    }
    return todayIso;
  }, [sales, todayIso]);

  const [selectedDate, setSelectedDate] = useState<string>(todayIso);

  // Sync selectedDate with latest available sale date when data changes
  useEffect(() => {
    if (latestDate) {
      setSelectedDate(latestDate);
    }
  }, [latestDate]);

  // Sort state
  const [sortField, setSortField] = useState<"date" | "total" | "nomor">("date");
  const [sortAsc, setSortAsc] = useState<boolean>(true);

  // Filter sales based on period
  const filteredSales = useMemo(() => {
    return sales.filter(s => {
      const saleDate = getSaleDate(s);
      if (!saleDate) return false;
      if (periodMode === "monthly") {
        return saleDate.startsWith(selectedMonth);
      }
      return saleDate === selectedDate;
    });
  }, [sales, periodMode, selectedMonth, selectedDate]);

  // Sort sales according to current sort criteria
  const displaySales = useMemo(() => {
    const list = [...filteredSales];
    list.sort((a, b) => {
      if (sortField === "total") {
        return sortAsc ? Number(a.total) - Number(b.total) : Number(b.total) - Number(a.total);
      }
      if (sortField === "nomor") {
        return sortAsc ? a.invoice_no.localeCompare(b.invoice_no) : b.invoice_no.localeCompare(a.invoice_no);
      }
      const da = getSaleDate(a);
      const db = getSaleDate(b);
      const diff = da.localeCompare(db);
      if (diff !== 0) return sortAsc ? diff : -diff;
      return sortAsc ? a.invoice_no.localeCompare(b.invoice_no) : b.invoice_no.localeCompare(a.invoice_no);
    });
    return list;
  }, [filteredSales, sortField, sortAsc]);

  // Statistics dynamically computed from current filtered sales
  const isCancelledReportSale = (s: Sale) => {
    const st = String(s.status || "").trim().toLowerCase();
    return st === "dibatalkan" || st === "batal" || st === "cancelled" || st === "void";
  };
  const validSales = filteredSales.filter(s => !isCancelledReportSale(s));
  const cancelledSales = filteredSales.filter(s => isCancelledReportSale(s));

  const totalPenjualan = validSales.reduce((sum, s) => sum + Number(s.total || 0), 0);
  const transaksiTercatat = validSales.length;
  const transaksiDibatalkan = cancelledSales.length;

  const monthNameMap: Record<string, string> = {
    "01": "Januari", "02": "Februari", "03": "Maret", "04": "April",
    "05": "Mei", "06": "Juni", "07": "Juli", "08": "Agustus",
    "09": "September", "10": "Oktober", "11": "November", "12": "Desember"
  };

  const periodCaption = useMemo(() => {
    if (periodMode === "monthly") {
      const [y, m] = selectedMonth.split("-");
      const mName = monthNameMap[m] || m;
      return `${mName} ${y}`;
    } else {
      const [y, m, d] = selectedDate.split("-");
      const mName = monthNameMap[m] || m;
      return `${Number(d)} ${mName} ${y}`;
    }
  }, [periodMode, selectedMonth, selectedDate]);

  const monthDisplayLabel = useMemo(() => {
    const [y, m] = selectedMonth.split("-");
    const enMonths: Record<string, string> = {
      "01": "January", "02": "February", "03": "March", "04": "April",
      "05": "May", "06": "June", "07": "July", "08": "August",
      "09": "September", "10": "October", "11": "November", "12": "December"
    };
    return `${enMonths[m] || m} ${y}`;
  }, [selectedMonth]);

  return (
    <>
      {/* Filter Panel (Matches image_6ae483cc.png) */}
      <section className="report-filter-panel">
        <div className="report-filter-controls">
          <div className="report-toggle-group">
            <button
              type="button"
              className={`report-toggle-btn ${periodMode === "daily" ? "active" : ""}`}
              onClick={() => setPeriodMode("daily")}
            >
              Harian
            </button>
            <button
              type="button"
              className={`report-toggle-btn ${periodMode === "monthly" ? "active" : ""}`}
              onClick={() => setPeriodMode("monthly")}
            >
              Bulanan
            </button>
          </div>

          {periodMode === "monthly" ? (
            <div className="report-date-selector" style={{ position: "relative", cursor: "pointer" }}>
              <span>{monthDisplayLabel}</span>
              <Calendar size={13} style={{ color: "#526754" }} />
              <input
                type="month"
                value={selectedMonth}
                onChange={e => e.target.value && setSelectedMonth(e.target.value)}
                style={{
                  position: "absolute",
                  inset: 0,
                  opacity: 0,
                  cursor: "pointer",
                  width: "100%",
                  height: "100%"
                }}
                title="Pilih bulan"
              />
            </div>
          ) : (
            <div className="report-date-selector">
              <input
                type="date"
                value={selectedDate}
                onChange={e => e.target.value && setSelectedDate(e.target.value)}
              />
            </div>
          )}
        </div>

        <button
          type="button"
          className="report-export-btn"
          onClick={onExport}
        >
          <Download size={13} /> Ekspor CSV
        </button>
      </section>

      {/* Period Subtitle */}
      <div className="report-period-caption">
        Periode: <strong>{periodCaption}</strong> · Asia/Jakarta
      </div>

      {/* 3 KPI Cards */}
      <div className="report-kpi-grid">
        <div className="report-kpi-card">
          <div className="report-kpi-top">
            <span className="report-kpi-label">Total penjualan</span>
            <div className="report-kpi-badge">
              <TrendingUp size={13} />
            </div>
          </div>
          <div className="report-kpi-value">{money(totalPenjualan)}</div>
          <div className="report-kpi-footer">Pendapatan transaksi yang sah</div>
        </div>

        <div className="report-kpi-card">
          <div className="report-kpi-top">
            <span className="report-kpi-label">Transaksi tercatat</span>
            <div className="report-kpi-badge">
              <FileText size={13} />
            </div>
          </div>
          <div className="report-kpi-value">{transaksiTercatat}</div>
          <div className="report-kpi-footer">Transaksi yang sah</div>
        </div>

        <div className="report-kpi-card">
          <div className="report-kpi-top">
            <span className="report-kpi-label">Transaksi dibatalkan</span>
            <div className="report-kpi-badge">
              <RotateCcw size={13} />
            </div>
          </div>
          <div className="report-kpi-value">{transaksiDibatalkan}</div>
          <div className="report-kpi-footer">Tidak dihitung dalam pendapatan</div>
        </div>
      </div>

      {/* Laporan Transaksi Panel */}
      <section className="report-table-panel">
        <div className="report-table-header">
          <h2>Laporan transaksi</h2>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th
                  onClick={() => {
                    if (sortField === "nomor") setSortAsc(v => !v);
                    else { setSortField("nomor"); setSortAsc(true); }
                  }}
                  style={{ cursor: "pointer", userSelect: "none" }}
                  title="Klik untuk mengurutkan transaksi"
                >
                  TRANSAKSI {sortField === "nomor" && (sortAsc ? "▲" : "▼")}
                </th>
                <th
                  onClick={() => {
                    if (sortField === "date") setSortAsc(v => !v);
                    else { setSortField("date"); setSortAsc(true); }
                  }}
                  style={{ cursor: "pointer", userSelect: "none" }}
                  title="Klik untuk mengurutkan tanggal"
                >
                  TANGGAL {sortField === "date" && (sortAsc ? "▲" : "▼")}
                </th>
                <th>STATUS</th>
                <th
                  style={{ textAlign: "right", cursor: "pointer", userSelect: "none" }}
                  onClick={() => {
                    if (sortField === "total") setSortAsc(v => !v);
                    else { setSortField("total"); setSortAsc(false); }
                  }}
                  title="Klik untuk mengurutkan total nominal"
                >
                  TOTAL {sortField === "total" && (sortAsc ? "▲" : "▼")}
                </th>
              </tr>
            </thead>
            <tbody>
              {displaySales.length ? (
                displaySales.map(s => {
                  const saleDateStr = getSaleDate(s);
                  const monthNamesShort: Record<string, string> = {
                    "01": "Jan", "02": "Feb", "03": "Mar", "04": "Apr",
                    "05": "Mei", "06": "Jun", "07": "Jul", "08": "Agu",
                    "09": "Sep", "10": "Okt", "11": "Nov", "12": "Des"
                  };
                  let dateText = s.created_at || "—";
                  if (saleDateStr && saleDateStr.length >= 10) {
                    const [y, m, d] = saleDateStr.split("-");
                    dateText = `${Number(d)} ${monthNamesShort[m] || m} ${y}`;
                  }

                  return (
                    <tr key={s.id}>
                      <td className="trx-code-col">
                        <strong>{s.invoice_no}</strong>
                        <small>{s.customer_name || s.notes || "Pendapatan jamu"}</small>
                      </td>
                      <td>{dateText}</td>
                      <td>
                        <span className="trx-status-pill">{s.status || "Tercatat"}</span>
                      </td>
                      <td className="trx-total-cell">
                        <div className="trx-total-wrap">
                          <span className="trx-amount">{money(s.total)}</span>
                          <button
                            type="button"
                            className="trx-detail-btn"
                            onClick={() => onViewDetail(s)}
                          >
                            Detail ↗
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={4} style={{ textAlign: "center", padding: "30px 20px", color: "#8a968b" }}>
                    Tidak ada transaksi pada periode ini.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

/* =========================================================================
   SETTINGS PAGE VIEW
   ========================================================================= */

function SettingsPageView({
  onExport,
  products,
  sales,
  configured
}: {
  onExport: () => void;
  products: Product[];
  sales: Sale[];
  configured: boolean;
}) {
  return (
    <div className="mid-split-grid">
      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2>Status Penyimpanan Online</h2>
            <p>Koneksi database Jamu Herbal</p>
          </div>
          <Settings size={18} style={{ color: "#7b8a7e" }} />
        </div>
        <div style={{ padding: "10px 20px 20px", fontSize: "11.5px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
            <div className={`connection-dot ${configured ? "connected" : ""}`} />
            <div>
              <strong>{configured ? "Supabase Terhubung" : "Koneksi Database Terputus"}</strong>
              <div style={{ fontSize: "10px", color: "#8a968b" }}>
                {configured ? "Data disimpan permanen di cloud melalui API server." : "Konfigurasi Supabase di server belum aktif atau gagal dihubungi."}
              </div>
            </div>
          </div>
          <p style={{ color: "#78867a", lineHeight: 1.5 }}>
            Semua perubahan stok botol dan pencatatan transaksi langsung tersinkronisasi.
          </p>
        </div>
      </section>

      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2>Cadangan & Ekspor</h2>
            <p>Amankan salinan data usaha Anda</p>
          </div>
          <Download size={18} style={{ color: "#7b8a7e" }} />
        </div>
        <div style={{ padding: "10px 20px 20px" }}>
          <div style={{ display: "flex", gap: 16, marginBottom: 16 }}>
            <div style={{ flex: 1, background: "#f8faf7", padding: "10px 14px", borderRadius: 8, border: "1px solid #e7eee5" }}>
              <span style={{ fontSize: "10px", color: "#8a968b" }}>Jumlah Barang</span>
              <strong style={{ display: "block", fontSize: "18px", color: "#255333" }}>{products.length}</strong>
            </div>
            <div style={{ flex: 1, background: "#f8faf7", padding: "10px 14px", borderRadius: 8, border: "1px solid #e7eee5" }}>
              <span style={{ fontSize: "10px", color: "#8a968b" }}>Jumlah Transaksi</span>
              <strong style={{ display: "block", fontSize: "18px", color: "#255333" }}>{sales.length}</strong>
            </div>
          </div>
          <button className="btn btn-secondary" style={{ width: "100%" }} onClick={onExport}>
            <Download size={14} /> Unduh Cadangan CSV
          </button>
        </div>
      </section>
    </div>
  );
}

/* =========================================================================
   KULAKAN WISNU VIEW
   ========================================================================= */

function KulakanWisnuView({
  kulakanList,
  isLocked,
  onUnlockRequest,
  onRefresh,
  setNotice,
  setError,
  showInputModal,
  setShowInputModal
}: {
  kulakanList: any[];
  isLocked: boolean;
  onUnlockRequest: () => void;
  onRefresh: () => Promise<void>;
  setNotice: (msg: string) => void;
  setError: (msg: string) => void;
  showInputModal: boolean;
  setShowInputModal: (v: boolean) => void;
}) {
  const PERMANENT_KULAKAN_MASTER = useMemo(() => [
    { code: "H", price: 31000 },
    { code: "KS", price: 31000 },
    { code: "SS", price: 31000 },
    { code: "SP", price: 28000 },
    { code: "M", price: 23000 },
    { code: "K", price: 23000 },
    { code: "O", price: 23000 },
    { code: "P", price: 23000 },
    { code: "B", price: 23000 },
    { code: "HJ", price: 23000 },
    { code: "PB", price: 23000 },
    { code: "PLS", price: 23000 },
    { code: "DRT", price: 23000 },
    { code: "KCM", price: 23000 },
    { code: "ML", price: 90000 }
  ], []);

  // Form input modal state
  const [inputTanggal, setInputTanggal] = useState(() => getTodayIsoDate());
  const [inputQuantities, setInputQuantities] = useState<Record<string, number | "">>({});
  const [modalError, setModalError] = useState("");
  const [saving, setSaving] = useState(false);
  const [activeTxId, setActiveTxId] = useState<string>(() => `kul-${Date.now()}-${Math.random().toString(16).substring(2, 8)}`);

  // Detail modal state
  const [selectedDetail, setSelectedDetail] = useState<any | null>(null);

  // Ketika mode pemilik dikunci, langsung tutup dan nonaktifkan modal input pengelolaan
  useEffect(() => {
    if (isLocked) {
      setShowInputModal(false);
      setModalError("");
    }
  }, [isLocked, setShowInputModal]);

  // Unpaid transactions (kulakan Lunas tidak dimasukkan ke dalam rekapan)
  const unpaidTransactions = useMemo(() => {
    return kulakanList.filter(k => String(k.status || "").toLowerCase() !== "paid");
  }, [kulakanList]);

  // BAGIAN 2: Data 15 produk untuk tabel rekapan belum dibayar
  const rekapanRows = useMemo(() => {
    return PERMANENT_KULAKAN_MASTER.map(p => {
      let qty = 0;
      for (const trx of unpaidTransactions) {
        for (const it of (trx.items || [])) {
          const c = String(it.kode_produk || it.code || "").trim().toUpperCase();
          if (c === p.code) {
            qty += Number(it.jumlah || 0);
          }
        }
      }
      const subtotal = qty * p.price;
      return {
        code: p.code,
        price: p.price,
        qty,
        subtotal
      };
    });
  }, [PERMANENT_KULAKAN_MASTER, unpaidTransactions]);

  const totalRekapanQty = useMemo(() => {
    return rekapanRows.reduce((sum, r) => sum + r.qty, 0);
  }, [rekapanRows]);

  const totalRekapanHarga = useMemo(() => {
    return rekapanRows.reduce((sum, r) => sum + r.subtotal, 0);
  }, [rekapanRows]);

  // 1. Total kulakan belum dibayar (seluruh tanggal dan bulan, hanya unpaid)
  const totalKulakanUnpaid = useMemo(() => {
    return kulakanList
      .filter(k => String(k.status || "").toLowerCase() !== "paid")
      .reduce((sum, k) => sum + (Number(k.total_harga) || 0), 0);
  }, [kulakanList]);

  // 2. Total kulakan bulan ini (Asia/Jakarta, bulan berjalan, transaksi unpaid + paid)
  const currentMonthIso = useMemo(() => {
    return getJakartaDateParts(new Date()).monthIso;
  }, []);

  const totalKulakanBulanIni = useMemo(() => {
    return kulakanList
      .filter(k => String(k.tanggal || "").trim().slice(0, 7) === currentMonthIso)
      .reduce((sum, k) => sum + (Number(k.total_harga) || 0), 0);
  }, [kulakanList, currentMonthIso]);

  // BAGIAN 3: Seluruh riwayat kulakan diurutkan dari transaksi terbaru
  const sortedRiwayat = useMemo(() => {
    return [...kulakanList].sort((a, b) => {
      const da = String(a.tanggal || "").slice(0, 10);
      const db = String(b.tanggal || "").slice(0, 10);
      const diff = db.localeCompare(da);
      if (diff !== 0) return diff;
      const ca = String(a.created_at || "");
      const cb = String(b.created_at || "");
      return cb.localeCompare(ca);
    });
  }, [kulakanList]);

  // Hitung total di dalam modal input kulakan
  const { inputTotalQty, inputTotalPrice } = useMemo(() => {
    let qTotal = 0;
    let pTotal = 0;
    for (const p of PERMANENT_KULAKAN_MASTER) {
      const q = Number(inputQuantities[p.code] || 0);
      if (q > 0) {
        qTotal += q;
        pTotal += q * p.price;
      }
    }
    return { inputTotalQty: qTotal, inputTotalPrice: pTotal };
  }, [PERMANENT_KULAKAN_MASTER, inputQuantities]);

  // Simpan input kulakan dari modal pop-up
  const handleSubmitInput = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLocked) {
      onUnlockRequest();
      return;
    }

    const items = PERMANENT_KULAKAN_MASTER
      .map(p => ({
        kode_produk: p.code,
        jumlah: Number(inputQuantities[p.code] || 0),
        harga_satuan: p.price
      }))
      .filter(i => i.jumlah > 0);

    if (items.length === 0) {
      setModalError("Minimal satu produk harus diisi jumlah botolnya (lebih dari 0).");
      return;
    }

    setSaving(true);
    setModalError("");
    setError("");

    try {
      const res = await createKulakanRecord({
        id: activeTxId,
        tanggal: inputTanggal,
        items
      });

      if (res?.already_exists) {
        setNotice("Transaksi kulakan ini sudah tercatat sebelumnya.");
      } else {
        setNotice("Pencatatan Kulakan Wisnu berhasil disimpan.");
      }

      // Reset form & generate fresh ID
      setInputQuantities({});
      setActiveTxId(`kul-${Date.now()}-${Math.random().toString(16).substring(2, 8)}`);
      setShowInputModal(false);
      await onRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Gagal menyimpan kulakan.";
      setModalError(msg);
      setError(msg);
    } finally {
      setSaving(false);
    }
  };

  // Lunasi tagihan transaksi kulakan
  const handlePayDetail = async (id: string) => {
    if (isLocked) {
      onUnlockRequest();
      return;
    }

    setSaving(true);
    setError("");

    try {
      const res = await payKulakanRecord(id);
      if (res?.already_paid) {
        setNotice("Tagihan kulakan sudah dalam status lunas.");
      } else {
        setNotice("Pembayaran kulakan berhasil dilunasi.");
      }
      setSelectedDetail(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal memproses pembayaran.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: "grid", gap: 24 }}>
      {/* Keterangan netral mode lihat saja saat mode pemilik terkunci */}
      {isLocked && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            fontSize: "12px",
            color: "#647566",
            background: "#f8faf7",
            border: "1px solid #e2ebe0",
            borderRadius: 8,
            padding: "8px 12px"
          }}
        >
          <Lock size={14} />
          <span>Mode lihat saja. Buka mode pemilik untuk mengelola data.</span>
        </div>
      )}

      {/* =========================================================================
         BAGIAN 2 — DUA KARTU RINGKASAN KEUANGAN
         ========================================================================= */}
      <section className="kulakan-summary-grid">
        <div className="metric-box" style={{ cursor: "default" }}>
          <div className="metric-box-head">
            <span>Total kulakan belum dibayar</span>
          </div>
          <div className="metric-box-value" style={{ color: "#255333" }}>
            {money(totalKulakanUnpaid)}
          </div>
          <div className="metric-box-sub">Total tagihan yang belum dilunasi</div>
        </div>

        <div className="metric-box" style={{ cursor: "default" }}>
          <div className="metric-box-head">
            <span>Total kulakan bulan ini</span>
          </div>
          <div className="metric-box-value">
            {money(totalKulakanBulanIni)}
          </div>
          <div className="metric-box-sub">Periode awal hingga akhir bulan berjalan.</div>
        </div>
      </section>

      {/* =========================================================================
         BAGIAN 3 — TABEL REKAPAN KULAKAN YANG BELUM DIBAYAR (COMPACT)
         ========================================================================= */}
      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2>Rekapan kulakan yang belum dibayar</h2>
            <p>Total tagihan kulakan yang belum dilunasi dari seluruh transaksi</p>
          </div>
        </div>
        <div className="table-wrap kulakan-table-container">
          <table className="kulakan-compact-table">
            <thead>
              <tr>
                <th style={{ width: "20%", textAlign: "left" }}>PRODUK</th>
                <th style={{ width: "25%", textAlign: "right" }}>HARGA</th>
                <th style={{ width: "20%", textAlign: "center" }}>JUMLAH</th>
                <th style={{ width: "35%", textAlign: "right" }}>TOTAL HARGA</th>
              </tr>
            </thead>
            <tbody>
              {rekapanRows.map(item => (
                <tr key={item.code}>
                  <td style={{ textAlign: "left" }}><strong>{item.code}</strong></td>
                  <td style={{ textAlign: "right" }}>{money(item.price)}</td>
                  <td style={{ textAlign: "center" }}>{item.qty}</td>
                  <td style={{ textAlign: "right", fontWeight: 700, color: item.subtotal > 0 ? "#255333" : "inherit" }}>
                    {money(item.subtotal)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="kulakan-table-total-row">
                <td style={{ textAlign: "left" }}><strong>TOTAL</strong></td>
                <td style={{ textAlign: "right" }}>—</td>
                <td style={{ textAlign: "center" }}><strong>{totalRekapanQty}</strong></td>
                <td style={{ textAlign: "right" }}><strong>{money(totalRekapanHarga)}</strong></td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      {/* =========================================================================
         BAGIAN 4 — TABEL RIWAYAT KULAKAN (COMPACT)
         ========================================================================= */}
      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2>Riwayat kulakan</h2>
            <p>Catatan seluruh transaksi pembelian kulakan</p>
          </div>
        </div>
        <div className="table-wrap kulakan-table-container">
          <table className="kulakan-compact-table">
            <thead>
              <tr>
                <th style={{ width: "22%", textAlign: "left" }}>TANGGAL</th>
                <th style={{ width: "18%", textAlign: "center" }}>JUMLAH</th>
                <th style={{ width: "26%", textAlign: "right" }}>TOTAL</th>
                <th style={{ width: "20%", textAlign: "center" }}>STATUS</th>
                <th style={{ width: "14%", textAlign: "right" }}>DETAIL</th>
              </tr>
            </thead>
            <tbody>
              {sortedRiwayat.length > 0 ? (
                sortedRiwayat.map(k => {
                  const isPaid = String(k.status || "").toLowerCase() === "paid";
                  return (
                    <tr key={k.id}>
                      <td style={{ textAlign: "left" }}><strong>{k.tanggal}</strong></td>
                      <td style={{ textAlign: "center" }}>{k.total_jumlah || 0} botol</td>
                      <td style={{ textAlign: "right" }}><strong style={{ color: "#255333" }}>{money(k.total_harga || 0)}</strong></td>
                      <td style={{ textAlign: "center" }}>
                        <span
                          className="trx-status-pill"
                          style={isPaid ? { background: "#eef7f0", color: "#2b7344" } : { background: "#fef3c7", color: "#b45309" }}
                        >
                          {isPaid ? "Lunas" : "Belum bayar"}
                        </span>
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <button
                          type="button"
                          className="trx-detail-btn"
                          onClick={() => setSelectedDetail(k)}
                        >
                          Detail ↗
                        </button>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={5} style={{ textAlign: "center", padding: "24px 16px", color: "#8a968b" }}>
                    Belum ada riwayat kulakan yang dicatat.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* =========================================================================
         MODAL: INPUT KULAKAN (POP-UP, HANYA MODE PEMILIK)
         ========================================================================= */}
      {!isLocked && showInputModal && (
        <div
          className="modal-backdrop"
          onMouseDown={e => {
            if (e.target === e.currentTarget && !saving) setShowInputModal(false);
          }}
        >
          <div className="daily-stock-modal" style={{ width: "min(100%, 720px)" }}>
            <div className="daily-stock-header">
              <h2>Input kulakan</h2>
              <button
                className="icon-btn"
                onClick={() => setShowInputModal(false)}
                aria-label="Tutup"
                disabled={saving}
              >
                <X size={17} />
              </button>
            </div>

            <div className="daily-stock-body">
              <div className="field-group" style={{ marginBottom: 14 }}>
                <label className="field-label">Tanggal kulakan</label>
                <input
                  type="date"
                  className="field-input"
                  value={inputTanggal}
                  onChange={e => setInputTanggal(e.target.value)}
                  style={{ maxWidth: 220 }}
                  required
                />
              </div>

              <p className="daily-stock-instruction">
                Masukkan jumlah botol setiap produk.
              </p>

              {modalError && (
                <div className="alert alert-error" style={{ marginBottom: 14 }}>
                  <AlertTriangle size={15} />
                  <span>{modalError}</span>
                </div>
              )}

              {/* Grid 3 kolom x 5 baris: H-KS-SS, SP-M-K, O-P-B, HJ-PB-PLS, DRT-KCM-ML */}
              <div className="kulakan-modal-grid">
                {PERMANENT_KULAKAN_MASTER.map(p => {
                  const rawVal = inputQuantities[p.code];
                  const displayVal = rawVal !== undefined ? rawVal : "";
                  return (
                    <div key={p.code} className="kulakan-modal-item">
                      <div className="kulakan-modal-item-head">
                        <span className="kulakan-modal-item-code">{p.code}</span>
                        <span className="kulakan-modal-item-price">{money(p.price)}</span>
                      </div>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        className="daily-stock-item-input"
                        placeholder="0"
                        value={displayVal}
                        onChange={e => {
                          const v = e.target.value === "" ? "" : Math.max(0, parseInt(e.target.value, 10) || 0);
                          setInputQuantities(prev => ({ ...prev, [p.code]: v }));
                        }}
                      />
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="daily-stock-footer" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
              <div style={{ fontSize: "12px", color: "#364d39" }}>
                <span>Total: <strong>{inputTotalQty} botol</strong></span>
                <span style={{ margin: "0 8px", color: "#c1cfc1" }}>·</span>
                <span>Nominal: <strong style={{ color: "#255333", fontSize: "14px" }}>{money(inputTotalPrice)}</strong></span>
              </div>
              <div style={{ display: "flex", gap: 10 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowInputModal(false)}
                  disabled={saving}
                >
                  Batal
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={handleSubmitInput}
                  disabled={saving || inputTotalQty === 0}
                >
                  {saving ? "Menyimpan…" : "Simpan kulakan"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
         MODAL: DETAIL KULAKAN (POP-UP)
         ========================================================================= */}
      {selectedDetail && (
        <div
          className="modal-backdrop"
          onMouseDown={e => {
            if (e.target === e.currentTarget && !saving) setSelectedDetail(null);
          }}
        >
          <div className="daily-stock-modal" style={{ width: "min(100%, 640px)" }}>
            <div className="daily-stock-header">
              <div>
                <h2>Detail kulakan</h2>
                <p style={{ margin: "4px 0 0", fontSize: "11px", color: "#7a8a7c" }}>
                  ID: {selectedDetail.id}
                </p>
              </div>
              <button
                className="icon-btn"
                onClick={() => setSelectedDetail(null)}
                aria-label="Tutup"
                disabled={saving}
              >
                <X size={17} />
              </button>
            </div>

            <div className="daily-stock-body">
              <div style={{ background: "#f8faf7", border: "1px solid #e2ebe0", borderRadius: 8, padding: "12px 16px", marginBottom: 16 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, fontSize: "12px" }}>
                  <span style={{ color: "#647566" }}>Tanggal kulakan:</span>
                  <strong>{selectedDetail.tanggal}</strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "12px" }}>
                  <span style={{ color: "#647566" }}>Status pembayaran:</span>
                  <span
                    className="trx-status-pill"
                    style={String(selectedDetail.status).toLowerCase() === "paid" ? { background: "#eef7f0", color: "#2b7344" } : { background: "#fef3c7", color: "#b45309" }}
                  >
                    {String(selectedDetail.status).toLowerCase() === "paid" ? "Lunas" : "Belum bayar"}
                  </span>
                </div>
                {String(selectedDetail.status).toLowerCase() === "paid" && selectedDetail.paid_at && (
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 8, paddingTop: 8, borderTop: "1px solid #edf2ec", fontSize: "11px", color: "#778578" }}>
                    <span>Waktu pembayaran:</span>
                    <span>{new Date(selectedDetail.paid_at).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })}</span>
                  </div>
                )}
              </div>

              <p style={{ fontSize: "11.5px", fontWeight: 700, color: "#2c3e2e", margin: "0 0 10px" }}>
                Rincian 15 Produk:
              </p>

              {/* Grid 3 kolom x 5 baris: H-KS-SS, SP-M-K, O-P-B, HJ-PB-PLS, DRT-KCM-ML */}
              <div className="kulakan-detail-grid">
                {PERMANENT_KULAKAN_MASTER.map(p => {
                  const foundItem = (selectedDetail.items || []).find(
                    (it: any) => String(it.kode_produk || it.code || "").trim().toUpperCase() === p.code
                  );
                  const qty = foundItem ? Number(foundItem.jumlah || 0) : 0;
                  return (
                    <div key={p.code} className="kulakan-detail-box">
                      <strong>{p.code} = {qty}</strong>
                      <span style={{ fontSize: "10px", color: "#7a8a7c" }}>{money(qty * p.price)}</span>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="daily-stock-footer" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
              <div style={{ fontSize: "12px", color: "#364d39" }}>
                <span>Total: <strong>{selectedDetail.total_jumlah || 0} botol</strong></span>
                <span style={{ margin: "0 8px", color: "#c1cfc1" }}>·</span>
                <span>Nominal: <strong style={{ color: "#255333", fontSize: "14px" }}>{money(selectedDetail.total_harga || 0)}</strong></span>
              </div>
              <div style={{ display: "flex", gap: 10 }}>
                {!isLocked && String(selectedDetail.status).toLowerCase() !== "paid" ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setSelectedDetail(null)}
                      disabled={saving}
                    >
                      Batal
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ background: "#d97706", borderColor: "#d97706" }}
                      onClick={() => handlePayDetail(selectedDetail.id)}
                      disabled={saving}
                    >
                      {saving ? "Memproses…" : "Bayar sekarang"}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setSelectedDetail(null)}
                  >
                    Tutup
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
