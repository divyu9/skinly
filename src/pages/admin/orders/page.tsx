import { useQuery, useAction, useMutation } from "@/lib/firebase-hooks";
import { api } from "@/lib/firebase-api";
import { Button } from "@/components/ui/button.tsx";
import { Card, CardContent } from "@/components/ui/card.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { PackageIcon, SearchIcon, TruckIcon, IndianRupeeIcon, FileTextIcon, ListChecksIcon, PackageCheckIcon, FileDownIcon, LoaderIcon, CalendarIcon, PlusIcon, AlertTriangleIcon } from "lucide-react";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription, EmptyContent } from "@/components/ui/empty.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { AdminLayout } from "@/components/admin-layout.tsx";
import { Authenticated, Unauthenticated, AuthLoading } from "@/lib/firebase-hooks";
import { SignInButton } from "@/components/ui/signin.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.tsx";
import { Label } from "@/components/ui/label.tsx";
import { Checkbox } from "@/components/ui/checkbox.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.tsx";
import { Calendar } from "@/components/ui/calendar.tsx";
import { toast } from "sonner";
import { useState, useMemo, useEffect } from "react";
import type { Id } from "@/lib/firebase-api";
import { PDFDocument } from "pdf-lib";
import { ManualOrderDialog } from "./manual-order-dialog.tsx";
import { buildPackList, packListText as packListTextOf } from "@/lib/pack-list";
import { DelhiveryBulkDialog } from "./_components/DelhiveryBulkDialog.tsx";
import { PackageCell, type PackageInfo } from "./_components/PackageCell.tsx";
import { OrderPhotoCell } from "./_components/OrderPhotoCell.tsx";
import { PaymentFollowUpButton } from "./_components/PaymentFollowUpButton.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu.tsx";
import { ORDER_STATUSES } from "@/lib/normalize-order.ts";
import { ADMIN_STATUS_LABELS, STATUS_BADGE, STATUS_DOT } from "@/lib/order-label.ts";

type DateFilter = "7" | "15" | "30" | "60" | "90" | "custom" | "all";

const ORDERS_QS_KEY = "skinly_admin_orders_qs";

function AdminOrdersPageInner() {
  const navigate = useNavigate();
  const [urlParams, setParams] = useSearchParams();
  /*
   * "Back to Orders" and the sidebar open /backend-skinly/orders with no
   * filters, which landed on Processing even when you came from Pending
   * payment. The last filters are kept for the browser tab and used when
   * the URL brings none.
   */
  const [params] = useState(() => {
    if (urlParams.toString()) return urlParams;
    try { return new URLSearchParams(sessionStorage.getItem(ORDERS_QS_KEY) || ""); } catch { return urlParams; }
  });
  /*
   * ?q= seeds the search, so "See orders" on a customer lands here already
   * filtered to them. The tab widens to All at the same time, or a customer
   * whose orders are all delivered would open on an empty Processing list.
   */
  const [statusFilter, setStatusFilter] = useState<string>(params.get("status") || (params.get("q") ? "all" : "processing"));
  const [paymentFilter, setPaymentFilter] = useState<string>(params.get("pay") || "all");
  // Delivered tab: by delivery date, newest or oldest first ("" = the list's own order).
  const [sortBy, setSortBy] = useState<string>(params.get("sort") || "");
  const [searchTerm, setSearchTerm] = useState(params.get("q") || "");
  const [selectedOrders, setSelectedOrders] = useState<Set<Id<"orders">>>(new Set());
  const [bookingRs, setBookingRs] = useState<{ done: number; total: number } | null>(null);
  const [showDelhiveryBulk, setShowDelhiveryBulk] = useState(false);

  // Date filter state
  const [dateFilter, setDateFilter] = useState<DateFilter>((params.get("date") as DateFilter) || "all");
  const [customStartDate, setCustomStartDate] = useState<Date | undefined>(() => (params.get("from") ? new Date(params.get("from") + "T00:00:00") : undefined));
  const [customEndDate, setCustomEndDate] = useState<Date | undefined>(() => (params.get("to") ? new Date(params.get("to") + "T00:00:00") : undefined));

  /*
   * Every filter lives in the URL, not only in this component: opening an
   * order and pressing Back used to land on the default tab with the search
   * gone. Replace, not push, so typing doesn't fill the history.
   */
  useEffect(() => {
    const ymd = (d?: Date) => (d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : "");
    const next = new URLSearchParams();
    next.set("status", statusFilter);
    if (searchTerm) next.set("q", searchTerm);
    if (paymentFilter !== "all") next.set("pay", paymentFilter);
    if (dateFilter !== "all") next.set("date", dateFilter);
    if (dateFilter === "custom" && customStartDate) next.set("from", ymd(customStartDate));
    if (dateFilter === "custom" && customEndDate) next.set("to", ymd(customEndDate));
    if (sortBy && statusFilter === "delivered") next.set("sort", sortBy);
    try { sessionStorage.setItem(ORDERS_QS_KEY, next.toString()); } catch { /* private mode */ }
    if (next.toString() !== urlParams.toString()) setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter, searchTerm, paymentFilter, dateFilter, customStartDate, customEndDate, sortBy]);

  // Bulk operations state
  const [showBulkShipDialog, setShowBulkShipDialog] = useState(false);
  const [showBulkLabelsDialog, setShowBulkLabelsDialog] = useState(false);
  const [isProcessingBulk, setIsProcessingBulk] = useState(false);
  const [bulkResults, setBulkResults] = useState<{
    type: "ship" | "labels";
    successful: number;
    failed: number;
    details: Array<{ orderNumber: string; error?: string; awb?: string }>;
  } | null>(null);

  // Manual order dialog state
  const [showManualOrderDialog, setShowManualOrderDialog] = useState(false);
  
  // Bulk status change state
  const [showBulkOrderStatusDialog, setShowBulkOrderStatusDialog] = useState(false);
  const [showBulkPaymentStatusDialog, setShowBulkPaymentStatusDialog] = useState(false);
  const [bulkNewOrderStatus, setBulkNewOrderStatus] = useState("processing");
  const [bulkNewPaymentStatus, setBulkNewPaymentStatus] = useState("success");

  // Actions
  const bulkCreateShipments = useAction(api.rapidshyp.bulkCreateShipments);
  const bulkFetchLabels = useAction(api.rapidshyp.bulkFetchLabels);
  const softDeleteOrders = useMutation(api.admin.orders.softDeleteOrders);
  const restoreOrders = useMutation(api.admin.orders.restoreOrders);
  const bulkUpdateOrderStatus = useMutation(api.admin.orders.bulkUpdateOrderStatus);
  const bulkUpdatePaymentStatus = useMutation(api.admin.orders.bulkUpdatePaymentStatus);

  const stats = useQuery(api.admin.orders.getOrderStats);
  const allOrders = useQuery(api.admin.orders.getAllOrders, {
    status: statusFilter === "failed" || statusFilter === "deleted" || statusFilter === "all" ? undefined : statusFilter,
    paymentStatus: statusFilter === "failed" ? "failed" : (paymentFilter !== "all" ? paymentFilter : undefined),
    showDeleted: statusFilter === "deleted",
  });
  const searchResults = useQuery(
    api.admin.orders.searchOrders,
    searchTerm.length >= 3 ? { searchTerm } : "skip"
  );

  const baseOrders = searchTerm.length >= 3 ? searchResults : allOrders;
  
  // Apply date filter to orders
  const displayOrders = useMemo(() => {
    if (!baseOrders) return undefined;
    const sorted = (list: any[]) => {
      if (statusFilter !== "delivered" || !sortBy) return list;
      const at = (o: any) => Number(o.deliveredAt || o.statusChangedAt || o.updatedAt || o._creationTime) || 0;
      return [...list].sort((a, b) => (sortBy === "delivered-asc" ? at(a) - at(b) : at(b) - at(a)));
    };
    if (dateFilter === "all") return sorted(baseOrders);
    
    let filtered = [...baseOrders];
    const now = Date.now();
    
    if (dateFilter === "custom") {
      if (customStartDate) {
        const startTime = customStartDate.getTime();
        filtered = filtered.filter(order => order._creationTime >= startTime);
      }
      if (customEndDate) {
        const endDate = new Date(customEndDate);
        endDate.setHours(23, 59, 59, 999);
        filtered = filtered.filter(order => order._creationTime <= endDate.getTime());
      }
    } else {
      const days = parseInt(dateFilter);
      const startTime = now - (days * 24 * 60 * 60 * 1000);
      filtered = filtered.filter(order => order._creationTime >= startTime);
    }
    
    return sorted(filtered);
  }, [baseOrders, dateFilter, customStartDate, customEndDate, statusFilter, sortBy]);

  // Package figures for the rows on screen, fetched in one call per page (getOrderPackages).
  const [packages, setPackages] = useState<Record<string, PackageInfo>>({});
  const [packageOverrides, setPackageOverrides] = useState<Record<string, any>>({});
  const packageIds = (displayOrders || []).map((o: any) => o._id).join(",");
  useEffect(() => {
    const ids = packageIds ? packageIds.split(",").filter((id: string) => !packages[id]) : [];
    if (!ids.length) return;
    let live = true;
    import("firebase/functions").then(({ getFunctions, httpsCallable }) =>
      httpsCallable(getFunctions(), "getOrderPackages")({ orderIds: ids.slice(0, 200) }))
      .then((r: any) => { if (live) setPackages((p) => ({ ...p, ...(r.data || {}) })); })
      .catch(() => { /* the column stays empty */ });
    return () => { live = false; };
  }, [packageIds]); // eslint-disable-line react-hooks/exhaustive-deps
  const computedStats = useMemo<Record<string, number>>(() => {
    // Zeroes rather than null: the render below dereferences every field, and
    // it is only safe today because of an early return three hundred lines
    // away. Moving that guard would turn this into a blank admin page.
    //
    // One counter per status, taken off the list itself, so a status added to
    // the vocabulary gets its tab and its number without being named here too.
    const blank = Object.fromEntries(ORDER_STATUSES.map((s) => [s, 0])) as Record<string, number>;
    if (!displayOrders) return {
      ...blank, total: 0, failed: 0, deleted: 0, totalRevenue: 0, pendingPayments: 0,
    };
    return {
      ...blank,
      ...Object.fromEntries(
        ORDER_STATUSES.map((s) => [s, displayOrders.filter((o: any) => o.status === s).length])
      ),
      total: displayOrders.length,
      failed: displayOrders.filter((o) => normalizePaymentStatus(o.paymentStatus) === "failed").length,
      deleted: displayOrders.filter((o) => o.isDeleted).length,
      totalRevenue: displayOrders
        .filter((o: any) => normalizePaymentStatus(o.paymentStatus) === "success" && !o.isReplacement)
        .reduce((sum, o) => sum + (o.total || 0), 0),
      pendingPayments: displayOrders.filter(
        (o) => normalizePaymentStatus(o.paymentStatus) === "pending" || !o.paymentStatus
      ).length,
      successfulPayments: displayOrders.filter((o) => normalizePaymentStatus(o.paymentStatus) === "success")
        .length,
      failedPayments: displayOrders.filter((o) => normalizePaymentStatus(o.paymentStatus) === "failed")
        .length,
    };
  }, [displayOrders]);

  const getStatusColor = (status: string) => STATUS_BADGE[status] || "";

  const getPaymentStatusColor = (status?: string) => {
    switch (status) {
      case "success":
        return "bg-green-500/10 text-green-600 border-green-500/20";
      case "pending":
        return "bg-yellow-500/10 text-yellow-600 border-yellow-500/20";
      case "failed":
        return "bg-red-500/10 text-red-600 border-red-500/20";
      default:
        return "bg-gray-500/10 text-gray-600 border-gray-500/20";
    }
  };

  function normalizePaymentStatus(value: any) {
    const v = String(value || "").toLowerCase();
    if (v === "paid") return "success";
    if (v === "pending") return "pending";
    if (v === "success") return "success";
    if (v === "failed") return "failed";
    return value;
  }

  function toMillis(value: any): number {
    if (!value) return 0;
    if (typeof value === "number") return value;
    if (typeof value?.toMillis === "function") return value.toMillis();
    if (typeof value?.seconds === "number") return value.seconds * 1000;
    return 0;
  }

  function formatDate(timestamp: any) {
    const ts = toMillis(timestamp);
    if (!ts) return "—";
    return new Date(ts).toLocaleDateString("en-IN", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  /**
   * "14 min ago" — how fresh a courier update is, which is the only thing
   * anyone wants to know about one at a glance.
   */
  function timeAgo(ts: number): string {
    const secs = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (secs < 60) return "just now";
    const mins = Math.round(secs / 60);
    if (mins < 60) return `${mins} min ago`;
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.round(hrs / 24);
    return days === 1 ? "yesterday" : `${days}d ago`;
  }

  const handleSelectOrder = (orderId: Id<"orders">, checked: boolean) => {
    const newSelected = new Set(selectedOrders);
    if (checked) {
      newSelected.add(orderId);
    } else {
      newSelected.delete(orderId);
    }
    setSelectedOrders(newSelected);
  };

  const handleSelectAll = (checked: boolean) => {
    if (checked && displayOrders) {
      setSelectedOrders(new Set(displayOrders.map((o) => o._id)));
    } else {
      setSelectedOrders(new Set());
    }
  };

  // Get valid orders for bulk ship (processing status, no AWB)
  const getValidShipOrders = () => {
    if (!displayOrders) return [];
    return displayOrders.filter((o) => 
      selectedOrders.has(o._id) && 
      o.status === "processing" && 
      !o.awbNumber
    );
  };

  // Get valid orders for bulk labels (shipped status, has labelUrl)
  // Orders whose label can be printed: booked with any courier (an AWB), not yet delivered.
  // The ticked ones, or — with none ticked — every one in the tab.
  const LABEL_STATUSES = new Set(["ready_to_ship", "shipped", "out_for_delivery", "processing"]);
  const getValidLabelOrders = () => {
    if (!displayOrders) return [];
    const pool = selectedOrders.size ? displayOrders.filter((o) => selectedOrders.has(o._id)) : displayOrders;
    return pool.filter((o: any) => o.awbNumber && !o.isDeleted && LABEL_STATUSES.has(String(o.status)) && (o.labelUrl || o.shippingProvider === "delhivery" || o.shippingProvider === "shipmozo"));
  };
  // 4×6 thermal (one label a page) or A4 (four a page), remembered.
  const [labelFormat, setLabelFormat] = useState<"4x6" | "a4">(() => {
    try { return localStorage.getItem("labelFormat") === "a4" ? "a4" : "4x6"; } catch { return "4x6"; }
  });

  const handleBulkShip = async () => {
    const validOrders = getValidShipOrders();
    if (validOrders.length === 0) return;

    setIsProcessingBulk(true);
    setShowBulkShipDialog(false);

    try {
      const results = await bulkCreateShipments({
        orderIds: validOrders.map((o) => o._id),
      });

      setBulkResults({
        type: "ship",
        successful: results.successful.length,
        failed: results.failed.length,
        details: [
          ...results.successful.map((r) => ({
            orderNumber: r.orderNumber,
            awb: r.awbNumber,
          })),
          ...results.failed.map((r) => ({
            orderNumber: r.orderNumber,
            error: r.error,
          })),
        ],
      });

      if (results.successful.length > 0) {
        toast.success(`${results.successful.length} shipments created successfully`);
      }
      if (results.failed.length > 0) {
        toast.error(`${results.failed.length} shipments failed`);
      }

      // Clear selection
      setSelectedOrders(new Set());
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to create shipments");
    } finally {
      setIsProcessingBulk(false);
    }
  };

  const handleBulkFetchLabels = async () => {
    const validOrders = getValidLabelOrders();
    if (validOrders.length === 0) return;

    setIsProcessingBulk(true);
    setShowBulkLabelsDialog(false);

    try {
      const results = await bulkFetchLabels({
        orderIds: validOrders.map((o) => o._id),
      });

      if (results.labels.length === 0) {
        toast.error("No labels found");
        setIsProcessingBulk(false);
        return;
      }

      console.log(`Loading ${results.labels.length} labels for ST4 format`);

      // Load all label PDFs from base64 data (fetched by backend)
      // A label is either a PDF (RapidShyp, Delhivery) or an image (Shipmozo).
      const labelPdfs: Array<{ orderNumber: string; pdf?: PDFDocument; image?: Uint8Array; asIs?: boolean }> = [];
      const loadErrors: Array<{ orderNumber: string; error: string }> = [];

      for (const label of results.labels as any[]) {
        try {
          // Shipmozo: an image, embedded straight into the merged PDF below. (Wrapping it
          // in a PDF of its own first came out blank: embedding that page lost the image.)
          if (label.pngBase64) {
            const bin = atob(label.pngBase64);
            const image = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) image[i] = bin.charCodeAt(i);
            if (!image.byteLength) throw new Error("Empty label image");
            labelPdfs.push({ orderNumber: label.orderNumber, image, asIs: !!label.asIs });
            continue;
          }
          console.log(`Loading label for ${label.orderNumber}`);
          
          // Convert base64 to bytes
          const base64Data = label.pdfBase64;
          const binaryString = atob(base64Data);
          const bytes = new Uint8Array(binaryString.length);
          for (let i = 0; i < binaryString.length; i++) {
            bytes[i] = binaryString.charCodeAt(i);
          }

          console.log(`Decoded ${bytes.byteLength} bytes for ${label.orderNumber}`);

          if (bytes.byteLength === 0) {
            throw new Error('Empty PDF data');
          }

          const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
          console.log(`Loaded PDF for ${label.orderNumber}, pages: ${pdf.getPageCount()}`);
          
          labelPdfs.push({ orderNumber: label.orderNumber, pdf, asIs: !!label.asIs });
        } catch (error) {
          const errorMsg = error instanceof Error ? error.message : 'Unknown error';
          console.error(`Failed to load label for ${label.orderNumber}:`, errorMsg);
          loadErrors.push({
            orderNumber: label.orderNumber,
            error: errorMsg,
          });
        }
      }

      if (labelPdfs.length === 0) {
        toast.error("Failed to load any labels");
        if (loadErrors.length > 0) {
          setBulkResults({
            type: "labels",
            successful: 0,
            failed: loadErrors.length,
            details: loadErrors.map((e) => ({
              orderNumber: e.orderNumber,
              error: e.error,
            })),
          });
        }
        setIsProcessingBulk(false);
        return;
      }

      console.log(`Successfully loaded ${labelPdfs.length} labels, creating ST4 layout`);

      // Amazon Shipping accepts only its own label at pickup: those come out in a file of
      // their own, every page exactly as the courier sent it (no logo, no scaling, no grid).
      const asIsLabels = labelPdfs.filter((e) => e.asIs);
      if (asIsLabels.length) {
        labelPdfs.splice(0, labelPdfs.length, ...labelPdfs.filter((e) => !e.asIs));
        const amazonPdf = await PDFDocument.create();
        for (const entry of asIsLabels) {
          try {
            if (entry.image) {
              const isJpg = entry.image[0] === 0xff && entry.image[1] === 0xd8;
              const img = isJpg ? await amazonPdf.embedJpg(entry.image) : await amazonPdf.embedPng(entry.image);
              // The picture alone on a page of its own proportions, 4 inches wide.
              const W = 288, H = (288 * img.height) / img.width;
              amazonPdf.addPage([W, H]).drawImage(img, { x: 0, y: 0, width: W, height: H });
            } else {
              const pages = await amazonPdf.copyPages(entry.pdf!, entry.pdf!.getPageIndices());
              pages.forEach((pg) => amazonPdf.addPage(pg));
            }
          } catch (error) {
            loadErrors.push({ orderNumber: entry.orderNumber, error: error instanceof Error ? error.message : "Failed to copy Amazon label" });
          }
        }
        const bytes = await amazonPdf.save();
        const aUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "application/pdf" }));
        const a = document.createElement("a");
        a.href = aUrl;
        a.download = `amazon-labels-${new Date().toISOString().slice(0, 10)}.pdf`;
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        URL.revokeObjectURL(aUrl);
        toast.success(`Downloaded ${asIsLabels.length} Amazon label(s) as they came, in a separate file`);
      }

      const mergedPdf = await PDFDocument.create();

      // Draws one label centred in a cell of the page, scaled to fit: a PDF's first page,
      // or the image itself (PNG, or JPEG by its magic bytes).
      const drawLabel = async (page: ReturnType<typeof mergedPdf.addPage>, entry: (typeof labelPdfs)[number], x: number, y: number, w: number, h: number) => {
        if (entry.image) {
          const isJpg = entry.image[0] === 0xff && entry.image[1] === 0xd8;
          const img = isJpg ? await mergedPdf.embedJpg(entry.image) : await mergedPdf.embedPng(entry.image);
          const sc = Math.min(w / img.width, h / img.height);
          page.drawImage(img, { x: x + (w - img.width * sc) / 2, y: y + (h - img.height * sc) / 2, width: img.width * sc, height: img.height * sc });
          return;
        }
        const [lp] = await mergedPdf.embedPages([entry.pdf!.getPages()[0]]);
        const sc = Math.min(w / lp.width, h / lp.height);
        page.drawPage(lp, { x: x + (w - lp.width * sc) / 2, y: y + (h - lp.height * sc) / 2, width: lp.width * sc, height: lp.height * sc });
      };

      // 4×6 thermal: one label a page (288 × 432 pt), scaled to fit.
      if (labelFormat === "4x6") {
        const W = 288, H = 432;
        for (const entry of labelPdfs) {
          try {
            await drawLabel(mergedPdf.addPage([W, H]), entry, 0, 0, W, H);
          } catch (error) {
            loadErrors.push({ orderNumber: entry.orderNumber, error: error instanceof Error ? error.message : "Failed to place label" });
          }
        }
      }

      // A4: ST4 layout (2×2 grid on A4 pages)
      if (labelFormat === "a4") {
      
      // A4 dimensions in points (72 points = 1 inch)
      const A4_WIDTH = 595.28;  // 210mm
      const A4_HEIGHT = 841.89; // 297mm
      
      // Each label occupies 1/4 of A4 page
      const LABEL_WIDTH = A4_WIDTH / 2;
      const LABEL_HEIGHT = A4_HEIGHT / 2;

      // Process labels in batches of 4 (one A4 page per batch)
      for (let i = 0; i < labelPdfs.length; i += 4) {
        const batch = labelPdfs.slice(i, i + 4);
        
        // Create new A4 page
        const a4Page = mergedPdf.addPage([A4_WIDTH, A4_HEIGHT]);
        
        // Position labels in 2×2 grid
        const positions = [
          { x: 0, y: LABEL_HEIGHT },           // Top-left
          { x: LABEL_WIDTH, y: LABEL_HEIGHT }, // Top-right
          { x: 0, y: 0 },                      // Bottom-left
          { x: LABEL_WIDTH, y: 0 },            // Bottom-right
        ];

        for (let j = 0; j < batch.length; j++) {
          const { orderNumber } = batch[j];
          const position = positions[j];
          
          try {
            await drawLabel(a4Page, batch[j], position.x, position.y, LABEL_WIDTH, LABEL_HEIGHT);
            
            console.log(`Placed label ${orderNumber} at position ${j + 1}/4 on page ${Math.floor(i / 4) + 1}`);
          } catch (error) {
            console.error(`Failed to embed label ${orderNumber}:`, error);
            loadErrors.push({
              orderNumber,
              error: error instanceof Error ? error.message : 'Failed to embed in ST4 layout',
            });
          }
        }
      }
      }

      // Download merged PDF (none when every label was Amazon's)
      if (labelPdfs.length) {
      const mergedPdfBytes = await mergedPdf.save();
      const blob = new Blob([new Uint8Array(mergedPdfBytes)], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `shipping-labels-${labelFormat === "4x6" ? "4x6" : "a4"}-${new Date().toISOString().slice(0, 10)}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      toast.success(labelFormat === "4x6"
        ? `Downloaded ${labelPdfs.length} labels (4×6, one a page)`
        : `Downloaded ${labelPdfs.length} labels (${Math.ceil(labelPdfs.length / 4)} A4 pages, four a page)`);
      }

      if (loadErrors.length > 0 || results.errors.length > 0) {
        setBulkResults({
          type: "labels",
          successful: labelPdfs.length,
          failed: loadErrors.length + results.errors.length,
          details: [
            ...loadErrors.map((e) => ({
              orderNumber: e.orderNumber,
              error: e.error,
            })),
            ...results.errors.map((e) => ({
              orderNumber: e.orderNumber,
              error: e.error,
            })),
          ],
        });
      }

      // Clear selection
      setSelectedOrders(new Set());
    } catch (error) {
      console.error('Bulk fetch labels error:', error);
      toast.error(error instanceof Error ? error.message : "Failed to fetch labels");
    } finally {
      setIsProcessingBulk(false);
    }
  };

  const handleSoftDelete = async () => {
    if (selectedOrders.size === 0) return;
    
    try {
      const result = await softDeleteOrders({
        orderIds: Array.from(selectedOrders),
      });
      toast.success(`${result.deletedCount} order(s) deleted successfully`);
      setSelectedOrders(new Set());
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to delete orders");
    }
  };

  const handleRestore = async () => {
    if (selectedOrders.size === 0) return;

    try {
      const result = await restoreOrders({
        orderIds: Array.from(selectedOrders),
      });
      toast.success(`${result.restoredCount} order(s) restored successfully`);
      setSelectedOrders(new Set());
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to restore orders");
    }
  };

  const handleBulkOrderStatus = async () => {
    if (selectedOrders.size === 0 || !bulkNewOrderStatus) return;
    try {
      const result = await bulkUpdateOrderStatus({
        orderIds: Array.from(selectedOrders),
        status: bulkNewOrderStatus,
      });
      // The server refuses a move the graph does not allow, so some of a
      // selection can go through and some not. Say which, rather than
      // reporting the whole batch as done.
      if (result.blockedCount) toast.warning(result.message);
      else toast.success(result.message || `${result.updatedCount} order(s) updated`);
      setSelectedOrders(new Set());
      setShowBulkOrderStatusDialog(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to update order status");
    }
  };

  const handleBulkPaymentStatus = async () => {
    if (selectedOrders.size === 0 || !bulkNewPaymentStatus) return;
    try {
      const result = await bulkUpdatePaymentStatus({
        orderIds: Array.from(selectedOrders),
        paymentStatus: bulkNewPaymentStatus,
      });
      toast.success(`${result.updatedCount} order(s) payment status updated to "${bulkNewPaymentStatus}"`);
      setSelectedOrders(new Set());
      setShowBulkPaymentStatusDialog(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to update payment status");
    }
  };

  /*
   * The order-page button "Order only, no shipment", for many at once: each
   * selected order is booked in RapidShyp with no courier or AWB, to process
   * in their panel. One at a time (the function books and writes back per
   * order); orders already shipped or already in RapidShyp are skipped, and
   * the server refuses them anyway.
   */
  const bulkCreateRapidshypOrders = async () => {
    if (!displayOrders || selectedOrders.size === 0) return;
    const chosen = displayOrders.filter((o: any) => selectedOrders.has(o._id));
    // Confirmed orders only: an unpaid checkout (CHK-…, pending or failed payment) is never shipped.
    const confirmed = (o: any) => !!o.orderNumber && !o.isDeleted && o.status !== "pending_payment" && o.paymentStatus !== "failed";
    // An add-on goes in its parent's parcel and is never booked on its own.
    const todo = chosen.filter((o: any) => !o.awbNumber && !o.rapidshypOrderId && confirmed(o) && !o.addOnTo);
    const skipped = chosen.length - todo.length;
    if (!todo.length) { toast.info("All selected orders are already shipped, already in RapidShyp, or unpaid"); return; }
    if (!confirm(`Create ${todo.length} order${todo.length > 1 ? "s" : ""} in RapidShyp (no shipment)?${skipped ? ` ${skipped} skipped: already shipped, already in RapidShyp, or unpaid.` : ""}`)) return;

    const { getFunctions, httpsCallable } = await import("firebase/functions");
    const call = httpsCallable(getFunctions(), "createRapidshypOrder");
    let ok = 0;
    const failed: string[] = [];
    setBookingRs({ done: 0, total: todo.length });
    for (const [i, o] of todo.entries() as IterableIterator<[number, any]>) {
      try { await call({ orderId: o._id }); ok++; }
      catch (e: any) { failed.push(`${(o as any).orderNumber || o._id}: ${e?.message || "failed"}`); }
      setBookingRs({ done: i + 1, total: todo.length });
    }
    setBookingRs(null);
    const summary = `${ok} created in RapidShyp${skipped ? `, ${skipped} skipped` : ""}${failed.length ? `, ${failed.length} failed` : ""}`;
    if (failed.length) toast.error(summary, { description: failed.slice(0, 5).join(" · "), duration: 15000 });
    else toast.success(summary);
  };

  /*
   * RapidShyp does not always send its webhook (functions/src/rapidshypSync.ts):
   * this asks it for the selected orders — or every open RapidShyp order —
   * and applies what it says: AWB, courier, status. Runs by itself every 30
   * minutes too.
   */
  const syncFromRapidshyp = async () => {
    const ids = [...selectedOrders];
    const t = toast.loading(ids.length ? `Asking RapidShyp about ${ids.length} order(s)…` : "Asking RapidShyp about every open order…");
    try {
      const { getFunctions, httpsCallable } = await import("firebase/functions");
      const r: any = (await httpsCallable(getFunctions(), "syncRapidshypOrders")({ orderIds: ids })).data;
      toast.success(`${r.checked} checked · ${r.moved?.length || 0} moved${r.noShipment ? ` · ${r.noShipment} not shipped in RapidShyp yet` : ""}${r.errors ? ` · ${r.errors} failed` : ""}`,
        { id: t, description: (r.moved || []).slice(0, 8).join(", "), duration: 10000 });
    } catch (e: any) {
      toast.error(e?.message || "Could not sync with RapidShyp", { id: t });
    }
  };

  const generatePackList = async () => {
    if (!displayOrders || selectedOrders.size === 0) {
      toast.error("Please select orders to generate pack list");
      return;
    }

    const selectedOrdersList = displayOrders.filter((o) =>
      selectedOrders.has(o._id)
    );

    // Design codes and pieces, for fetching the sheets from the godown in one
    // trip (src/lib/pack-list.ts). Variant names are not SKUs.
    let packListText: string;
    try {
      const list = await buildPackList(selectedOrdersList as any);
      packListText = packListTextOf(selectedOrdersList.length, list);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not build the pack list");
      return;
    }

    // Download as text file
    const blob = new Blob([packListText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `pack-list-${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    toast.success(`Pack list generated for ${selectedOrders.size} orders`);
  };

  if (!stats || displayOrders === undefined) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-32 w-full" />
          ))}
        </div>
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  /** A stat tile that also opens the tab it counts. */
  const Tile = ({ label, value, sub, icon: Icon, tone, to }: {
    label: string; value: string; sub: string; icon: any; tone: string; to?: string;
  }) => (
    <button
      type="button"
      onClick={to ? () => setStatusFilter(to) : undefined}
      className={`tile ${to ? "tile-press cursor-pointer" : "cursor-default"} rounded-xl p-4 text-left`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</span>
        <span className={`grid size-7 place-items-center rounded-md ${tone}`}>
          <Icon className="size-4" />
        </span>
      </div>
      <div className="mt-2 text-3xl font-bold tabular-nums leading-none">{value}</div>
      <p className="mt-1.5 text-xs text-muted-foreground">{sub}</p>
    </button>
  );

  const inTransit = stats.ready_to_ship + stats.shipped + stats.out_for_delivery;
  const attention = stats.undelivered + stats.rto;

  return (
    <div className="admin-brandy space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Orders</h1>
          {/* The teal rule is the wordmark's own colour — it says whose shop this is. */}
          <div className="mt-1.5 h-1 w-14 rounded-full bg-brand" />
          <p className="mt-2 text-sm text-muted-foreground">
            {stats.total} orders · {inTransit} on the way · {stats.processing} waiting to be packed
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            to="/backend-skinly/tax-export"
            state={selectedOrders.size > 0 ? { selectedOrderIds: Array.from(selectedOrders) } : undefined}
          >
            <Button variant="outline" className="sticker-sm sticker-press rounded-lg">
              <FileTextIcon className="size-4 mr-2" />
              Export for Tax
            </Button>
          </Link>
          <Button className="sticker-sm sticker-press rounded-lg" onClick={() => setShowManualOrderDialog(true)}>
            <PlusIcon className="size-4 mr-2" />
            New Order
          </Button>
        </div>
      </div>

      {/*
        Four numbers about the shop, not about whichever tab is open — and each
        one opens the list behind it, because every one of them is a question
        whose next step is "show me which".
      */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        <Tile
          label="Revenue" value={`₹${Number(stats.revenue || 0).toLocaleString("en-IN")}`}
          sub={`${stats.paidOrders || 0} paid orders`}
          icon={IndianRupeeIcon} tone="bg-brand/15 text-brand"
        />
        <Tile
          label="To pack" value={String(stats.processing)}
          sub={stats.processing ? "Ready for a label" : "Nothing waiting"}
          icon={PackageIcon} tone="bg-purple-500/15 text-purple-600" to="processing"
        />
        <Tile
          label="On the way" value={String(inTransit)}
          sub={`${stats.delivered} delivered so far`}
          icon={TruckIcon} tone="bg-indigo-500/15 text-indigo-600" to="shipped"
        />
        <Tile
          label="Needs a look" value={String(attention)}
          sub={attention ? "Failed delivery or returned" : "Nothing stuck"}
          icon={attention ? AlertTriangleIcon : PackageCheckIcon}
          tone={attention ? "bg-amber-500/15 text-amber-600" : "bg-green-500/15 text-green-600"}
          to={stats.undelivered ? "undelivered" : "rto"}
        />
      </div>

      {/*
        The pipeline, left to right, in the order a parcel passes through it,
        with the three views that are not stages set apart after a divider.
        A count of zero is dimmed rather than hidden, so the row does not
        reshuffle itself as the day goes on.
      */}
      {/* Wrapped, not scrolled: a scrolling row showed no scrollbar on a Mac
          and cut the last statuses off at the edge with nothing to say there
          were more. Every status is always on screen now. */}
      <div className="pb-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {ORDER_STATUSES.map((st) => {
            const on = statusFilter === st;
            const n = stats[st] || 0;
            return (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`flex shrink-0 items-center gap-2 rounded-full border-2 px-3 py-1.5 text-sm font-medium transition-colors ${
                  on ? `${STATUS_BADGE[st]} border-current` : "border-transparent text-muted-foreground hover:bg-muted"
                }`}
              >
                <span className={`size-2 rounded-full ${STATUS_DOT[st]} ${n ? "" : "opacity-30"}`} />
                {ADMIN_STATUS_LABELS[st]}
                <span className={`tabular-nums text-xs font-semibold ${n ? "" : "opacity-40"}`}>{n}</span>
              </button>
            );
          })}

          <span className="mx-1 hidden h-6 w-px shrink-0 bg-border sm:block" />

          {([
            ["failed", "Payment failed", stats.failed],
            ["deleted", "Deleted", stats.deleted],
            ["all", "All", stats.total],
          ] as const).map(([value, label, n]) => (
            <button
              key={value}
              type="button"
              onClick={() => setStatusFilter(value)}
              className={`flex shrink-0 items-center gap-2 rounded-full border-2 px-3 py-1.5 text-sm font-medium transition-colors ${
                statusFilter === value
                  ? "border-current bg-muted text-foreground"
                  : "border-transparent text-muted-foreground hover:bg-muted"
              }`}
            >
              {label}
              <span className={`tabular-nums text-xs font-semibold ${n ? "" : "opacity-40"}`}>{n || 0}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Filters and Search */}
      <Card>
        <CardContent className="pt-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
            <div className="md:col-span-2">
              <Label htmlFor="search">Search Orders</Label>
              <div className="relative">
                <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
                <Input
                  id="search"
                  placeholder="Search by order #, name, or phone..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-9"
                />
              </div>
            </div>

            <div>
              <Label>Payment Status</Label>
              <Select value={paymentFilter} onValueChange={setPaymentFilter}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Payments</SelectItem>
                  <SelectItem value="pending">Pending</SelectItem>
                  <SelectItem value="success">Success</SelectItem>
                  <SelectItem value="failed">Failed</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Date Filter */}
          <div className="flex flex-wrap items-center gap-3 pt-4 border-t">
            <div className="flex items-center gap-2">
              <CalendarIcon className="size-4 text-muted-foreground" />
              <span className="text-sm font-medium">Order Date:</span>
            </div>
            <Select value={dateFilter} onValueChange={(value) => setDateFilter(value as DateFilter)}>
              <SelectTrigger className="w-[180px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Time</SelectItem>
                <SelectItem value="7">Last 7 Days</SelectItem>
                <SelectItem value="15">Last 15 Days</SelectItem>
                <SelectItem value="30">Last 30 Days</SelectItem>
                <SelectItem value="60">Last 60 Days</SelectItem>
                <SelectItem value="90">Last 90 Days</SelectItem>
                <SelectItem value="custom">Custom Range</SelectItem>
              </SelectContent>
            </Select>
            
            {dateFilter === "custom" && (
              <div className="flex items-center gap-2">
                <Popover>
                  <PopoverTrigger asChild>
                    <Button variant="outline" size="sm">
                      {customStartDate ? formatDate(customStartDate.getTime()) : "Start Date"}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0">
                    <Calendar
                      mode="single"
                      selected={customStartDate}
                      onSelect={setCustomStartDate}
                      initialFocus
                    />
                  </PopoverContent>
                </Popover>
                <span className="text-sm text-muted-foreground">to</span>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button variant="outline" size="sm">
                      {customEndDate ? formatDate(customEndDate.getTime()) : "End Date"}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0">
                    <Calendar
                      mode="single"
                      selected={customEndDate}
                      onSelect={setCustomEndDate}
                      initialFocus
                    />
                  </PopoverContent>
                </Popover>
              </div>
            )}
            
            {statusFilter === "delivered" && (
              <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} aria-label="Sort delivered orders"
                className="h-9 rounded-md border bg-background px-3 text-sm">
                <option value="">Sort: order number</option>
                <option value="delivered-desc">Latest delivered first</option>
                <option value="delivered-asc">Oldest delivered first</option>
              </select>
            )}

            {(dateFilter !== "all" || statusFilter !== "all" || paymentFilter !== "all" || searchTerm.length >= 3) && (
              <Button 
                variant="ghost" 
                size="sm" 
                onClick={() => {
                  setDateFilter("all");
                  setStatusFilter("all");
                  setPaymentFilter("all");
                  setSearchTerm("");
                  setCustomStartDate(undefined);
                  setCustomEndDate(undefined);
                }}
              >
                Clear All Filters
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Bulk Operation Buttons */}
      {displayOrders && displayOrders.length > 0 && (
        <div className="flex items-center justify-between">
          <div className="text-sm text-muted-foreground">
            {selectedOrders.size > 0
              ? `${selectedOrders.size} order${selectedOrders.size > 1 ? "s" : ""} selected`
              : "Select orders for bulk operations"}
          </div>
          <div className="flex gap-2">
            {/* RapidShyp, both ways in one menu: ship now, or book the order only. */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="default" disabled={isProcessingBulk || !!bookingRs}>
                  {isProcessingBulk || bookingRs ? <LoaderIcon className="size-4 mr-2 animate-spin" /> : <PackageCheckIcon className="size-4 mr-2" />}
                  {bookingRs ? `RapidShyp ${bookingRs.done}/${bookingRs.total}…` : `RapidShyp (${selectedOrders.size}) ▾`}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem disabled={statusFilter !== "processing" || getValidShipOrders().length === 0} onSelect={() => setShowBulkShipDialog(true)}>
                  Ship now — courier and AWB ({statusFilter === "processing" ? getValidShipOrders().length : "Processing tab"})
                </DropdownMenuItem>
                <DropdownMenuItem disabled={selectedOrders.size === 0} onSelect={() => void bulkCreateRapidshypOrders()}>
                  Create orders only, no shipment ({selectedOrders.size})
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void syncFromRapidshyp()}>
                  Sync status from RapidShyp ({selectedOrders.size || "all open"})
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Compare & ship: each order priced with Delhivery Direct and RapidShyp's couriers, then booked on the chosen route. */}
            <Button variant="outline" disabled={selectedOrders.size === 0} onClick={() => setShowDelhiveryBulk(true)}>
              <TruckIcon className="size-4 mr-2" />
              Compare & ship ({selectedOrders.size})
            </Button>
            
            {/* Print labels: Ready to ship and Shipped — the ticked orders, or all in the tab. */}
            {(statusFilter === "ready_to_ship" || statusFilter === "shipped") && (
              <Button
                onClick={() => setShowBulkLabelsDialog(true)}
                disabled={isProcessingBulk || getValidLabelOrders().length === 0}
                variant="default"
              >
                {isProcessingBulk ? (
                  <LoaderIcon className="size-4 mr-2 animate-spin" />
                ) : (
                  <FileDownIcon className="size-4 mr-2" />
                )}
                Print labels ({selectedOrders.size ? getValidLabelOrders().length : `all ${getValidLabelOrders().length}`})
              </Button>
            )}
            
            {/* Bulk Order Status Change */}
            <Button
              onClick={() => setShowBulkOrderStatusDialog(true)}
              disabled={selectedOrders.size === 0}
              variant="outline"
            >
              Change Order Status ({selectedOrders.size})
            </Button>

            {/* Bulk Payment Status Change */}
            <Button
              onClick={() => setShowBulkPaymentStatusDialog(true)}
              disabled={selectedOrders.size === 0}
              variant="outline"
            >
              Change Payment Status ({selectedOrders.size})
            </Button>

            {/* Soft Delete - All tabs except deleted */}
            {statusFilter !== "deleted" && (
              <Button
                onClick={() => handleSoftDelete()}
                disabled={selectedOrders.size === 0}
                variant="destructive"
              >
                Delete Selected ({selectedOrders.size})
              </Button>
            )}

            {/* Restore - Deleted tab only */}
            {statusFilter === "deleted" && (
              <Button
                onClick={() => handleRestore()}
                disabled={selectedOrders.size === 0}
                variant="default"
              >
                Restore Selected ({selectedOrders.size})
              </Button>
            )}

            {/* Pack List - All tabs */}
            <Button
              onClick={generatePackList}
              disabled={selectedOrders.size === 0}
              variant="outline"
            >
              <ListChecksIcon className="size-4 mr-2" />
              Generate Pack List ({selectedOrders.size})
            </Button>


          </div>
        </div>
      )}

      {/* Orders Table */}
      {displayOrders.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <PackageIcon />
            </EmptyMedia>
            <EmptyTitle>
              {searchTerm ? "No orders found" : "No orders yet"}
            </EmptyTitle>
            <EmptyDescription>
              {searchTerm
                ? "Try adjusting your search or filters"
                : "Orders will appear here when customers make purchases"}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="tile overflow-hidden rounded-xl">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b-2 border-ink/10 bg-muted/60">
                <tr className="[&>th]:px-3 [&>th]:py-2.5 [&>th]:text-left [&>th]:text-[11px] [&>th]:font-semibold [&>th]:uppercase [&>th]:tracking-wider [&>th]:text-muted-foreground">
                  <th className="w-10">
                    <Checkbox
                      className="w-4 h-4 bg-background border-2 border-black/60 dark:border-white/60 data-[state=checked]:bg-primary data-[state=checked]:border-primary data-[state=checked]:text-primary-foreground"
                      checked={displayOrders.length > 0 && selectedOrders.size === displayOrders.length}
                      onCheckedChange={handleSelectAll}
                    />
                  </th>
                  <th className="w-20">Photo</th>
                  <th>Order</th>
                  <th>Customer</th>
                  <th>Ships to</th>
                  <th className="!text-right">Value</th>
                  <th>Package</th>
                  <th>Status</th>
                  <th>Tracking</th>
                  <th>Payment</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {displayOrders.map((order) => {
                  const pay = normalizePaymentStatus(order.paymentStatus) || "pending";
                  const awb = order.awbNumber || order.manualTrackingNumber || "";
                  const courier = order.courierName || order.manualCourierCompany || "";
                  return (
                    <tr
                      key={order._id}
                      className="cursor-pointer transition-colors hover:bg-brand/[0.04]"
                      onClick={(e) => {
                        // Don't navigate if clicking the checkbox or a link
                        const el = e.target as HTMLElement;
                        if (el.closest('button[role="checkbox"]') || el.closest("a")) return;
                        navigate(`/backend-skinly/orders/${order._id}`);
                      }}
                    >
                      <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                        <Checkbox
                          className="w-4 h-4 bg-background border-2 border-black/60 dark:border-white/60 data-[state=checked]:bg-primary data-[state=checked]:border-primary data-[state=checked]:text-primary-foreground"
                          checked={selectedOrders.has(order._id)}
                          onCheckedChange={(checked) => handleSelectOrder(order._id, checked as boolean)}
                        />
                      </td>

                      {/* stopPropagation: the large photo is in here too, and a click on it must not open the order. */}
                      <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                        <OrderPhotoCell items={order.items} orderNumber={order.orderNumber || order.checkoutRef || order.failedOrderNumber || "Pending"} />
                      </td>

                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <div className="font-mono text-sm font-semibold">
                          {order.orderNumber || order.checkoutRef || order.failedOrderNumber || "Pending"}
                          {(order as any).addOnTo && (
                            <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-amber-900" title="Bought after the order: pack it in that order's parcel, do not ship it separately">
                              Add-on to {(order as any).parentOrderNumber || "order"}
                            </span>
                          )}
                          {/* Paid add-ons only (syncPaidAddOns): an unpaid add-on checkout is nothing to pack. */}
                          {((order as any).paidAddOnIds?.length || 0) > 0 && (
                            <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-amber-900" title="The customer added items after ordering and paid for them: pack them in this parcel (see the order)">
                              + add-on
                            </span>
                          )}
                          {(order as any).referred && (
                            <span className="ml-1.5 rounded-full bg-pink-100 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-pink-800" title="Came through a customer's referral link — see the order">
                              Referral
                            </span>
                          )}
                        </div>
                        {order.invoiceNumber && (
                          <div className="font-mono text-[11px] text-muted-foreground">{order.invoiceNumber}</div>
                        )}
                        <div className="text-xs text-muted-foreground">
                          {formatDate(order._creationTime ?? order.createdAt)}
                        </div>
                      </td>

                      <td className="px-3 py-2.5">
                        <div className="text-sm font-medium">
                          {order.shippingAddress?.fullName || order.customerName || "—"}
                        </div>
                        <div className="text-xs tabular-nums text-muted-foreground">
                          {order.shippingAddress?.phone || order.phone || "—"}
                        </div>
                        {/* Left at the payment step: one click to ask why, with their pay link. */}
                        {(pay === "pending" || pay === "failed") && order.paymentMethod !== "cod" && !order.isDeleted && order.status !== "cancelled" && (
                          <PaymentFollowUpButton order={order} />
                        )}
                      </td>

                      <td className="px-3 py-2.5">
                        <div className="text-sm">{order.shippingAddress?.city || "—"}</div>
                        <div className="text-xs text-muted-foreground">
                          {order.items?.length ?? 0} item{(order.items?.length ?? 0) === 1 ? "" : "s"}
                        </div>
                      </td>

                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        <div className="text-sm font-semibold tabular-nums">
                          ₹{(order.total || 0).toFixed(0)}
                        </div>
                        {order.paymentMethod === "cod" && (
                          <div className="text-xs text-amber-600">
                            COD{order.codAmount > 0 ? ` ₹${order.codAmount.toFixed(0)}` : ""}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-2.5 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <PackageCell
                          orderId={order._id}
                          info={packages[order._id]}
                          override={packageOverrides[order._id] !== undefined ? packageOverrides[order._id] : (order as any).packageOverride}
                          locked={!!order.awbNumber}
                          onSaved={(ov) => {
                            setPackageOverrides((m) => ({ ...m, [order._id]: ov }));
                            setPackages((m) => {
                              const cur = m[order._id];
                              if (!cur) return m;
                              const eff = { ...cur.computed, ...(ov || {}) } as any;
                              for (const k of ["weightGrams", "lengthCm", "breadthCm", "heightCm"]) eff[k] = k === "weightGrams" ? Math.round(eff[k]) : Math.ceil(eff[k]);
                              return { ...m, [order._id]: { ...cur, effective: eff, overridden: !!ov } };
                            });
                          }}
                        />
                      </td>

                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium ${getStatusColor(order.status)}`}>
                          <span className={`size-1.5 rounded-full ${STATUS_DOT[order.status] || "bg-muted-foreground"}`} />
                          {ADMIN_STATUS_LABELS[order.status] || order.status}
                        </span>
                      </td>

                      {/*
                        What the courier last said, on the row itself. It used
                        to live two clicks away on the order page, so the only
                        way to see that a parcel had stalled was to open every
                        one of them.
                      */}
                      <td className="px-3 py-2.5">
                        {awb ? (
                          <>
                            <div className="text-xs font-medium">
                              {courier || "Courier"}
                              {order.trackingUrl ? (
                                <a
                                  href={order.trackingUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="ml-1 font-mono text-brand hover:underline"
                                >
                                  {awb}
                                </a>
                              ) : (
                                <span className="ml-1 font-mono text-muted-foreground">{awb}</span>
                              )}
                            </div>
                            <div className="max-w-[16rem] truncate text-xs text-muted-foreground">
                              {order.shippingStatus || "No update yet"}
                              {order.lastTrackingEventAt ? ` · ${timeAgo(order.lastTrackingEventAt)}` : ""}
                            </div>
                          </>
                        ) : (
                          <span className="text-xs text-muted-foreground">Not shipped</span>
                        )}
                      </td>

                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${getPaymentStatusColor(pay)}`}>
                          {pay}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Bulk Ship Confirmation Dialog */}
      <Dialog open={showBulkShipDialog} onOpenChange={setShowBulkShipDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Bulk Create Shipments</DialogTitle>
            <DialogDescription>
              Create RapidShyp shipments for {getValidShipOrders().length} selected orders?
            </DialogDescription>
          </DialogHeader>
          <div className="py-4">
            <p className="text-sm text-muted-foreground mb-2">Orders to ship:</p>
            <div className="max-h-48 overflow-y-auto space-y-1">
              {getValidShipOrders().map((order) => (
                <div key={order._id} className="text-sm font-mono">
                  {order.orderNumber} - {order.shippingAddress.fullName}
                </div>
              ))}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowBulkShipDialog(false)}>
              Cancel
            </Button>
            <Button onClick={handleBulkShip}>
              Create Shipments
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk Fetch Labels Confirmation Dialog */}
      <Dialog open={showBulkLabelsDialog} onOpenChange={setShowBulkLabelsDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Print labels</DialogTitle>
            <DialogDescription>
              One PDF with the labels of {getValidLabelOrders().length} {selectedOrders.size ? "selected" : "(all in this tab)"} orders — RapidShyp, Delhivery and Shipmozo together.
            </DialogDescription>
          </DialogHeader>
          <div className="flex gap-2 pt-2">
            {([["4x6", "4×6 thermal (1 a page)"], ["a4", "A4 (4 a page)"]] as const).map(([v, label]) => (
              <Button key={v} type="button" size="sm" variant={labelFormat === v ? "default" : "outline"}
                onClick={() => { setLabelFormat(v); try { localStorage.setItem("labelFormat", v); } catch { /* fine */ } }}>
                {label}
              </Button>
            ))}
          </div>
          <div className="py-4">
            <p className="text-sm text-muted-foreground mb-2">Orders:</p>
            <div className="max-h-48 overflow-y-auto space-y-1">
              {getValidLabelOrders().map((order) => (
                <div key={order._id} className="text-sm font-mono">
                  {order.orderNumber} - AWB: {order.awbNumber}{(order as any).courierName ? ` · ${(order as any).courierName}` : ""}
                </div>
              ))}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowBulkLabelsDialog(false)}>
              Cancel
            </Button>
            <Button onClick={handleBulkFetchLabels} disabled={getValidLabelOrders().length === 0}>
              Download labels PDF
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk Results Dialog */}
      {bulkResults && (
        <Dialog open={!!bulkResults} onOpenChange={() => setBulkResults(null)}>
          <DialogContent className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>
                {bulkResults.type === "ship" ? "Shipment Results" : "Label Fetch Results"}
              </DialogTitle>
              <DialogDescription>
                {bulkResults.successful} successful, {bulkResults.failed} failed
              </DialogDescription>
            </DialogHeader>
            <div className="py-4 max-h-96 overflow-y-auto">
              {bulkResults.details.map((detail, idx) => (
                <div
                  key={idx}
                  className={`p-3 mb-2 rounded border ${
                    detail.error ? "bg-red-50 border-red-200" : "bg-green-50 border-green-200"
                  }`}
                >
                  <div className="flex items-start justify-between">
                    <div>
                      <span className="font-mono text-sm font-medium">{detail.orderNumber}</span>
                      {detail.awb && (
                        <span className="ml-2 text-xs text-muted-foreground">AWB: {detail.awb}</span>
                      )}
                    </div>
                    {detail.error ? (
                      <Badge variant="destructive">Failed</Badge>
                    ) : (
                      <Badge variant="default" className="bg-green-600">Success</Badge>
                    )}
                  </div>
                  {detail.error && (
                    <p className="text-xs text-red-600 mt-1">{detail.error}</p>
                  )}
                </div>
              ))}
            </div>
            <DialogFooter>
              <Button onClick={() => setBulkResults(null)}>Close</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Manual Order Dialog */}
      <DelhiveryBulkDialog
        open={showDelhiveryBulk}
        onOpenChange={setShowDelhiveryBulk}
        orders={(displayOrders || []).filter((o: any) => selectedOrders.has(o._id))}
      />
      <ManualOrderDialog
        open={showManualOrderDialog}
        onOpenChange={setShowManualOrderDialog}
      />

      {/* Bulk Order Status Change Dialog */}
      <Dialog open={showBulkOrderStatusDialog} onOpenChange={setShowBulkOrderStatusDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Change Order Status</DialogTitle>
            <DialogDescription>
              Update order status for {selectedOrders.size} selected order{selectedOrders.size !== 1 ? "s" : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="py-4">
            <Label htmlFor="bulk-order-status">New Order Status</Label>
            <Select value={bulkNewOrderStatus} onValueChange={setBulkNewOrderStatus}>
              <SelectTrigger id="bulk-order-status" className="mt-2">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ORDER_STATUSES.map((st) => (
                  <SelectItem key={st} value={st}>{ADMIN_STATUS_LABELS[st]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowBulkOrderStatusDialog(false)}>
              Cancel
            </Button>
            <Button onClick={handleBulkOrderStatus}>
              Update {selectedOrders.size} Order{selectedOrders.size !== 1 ? "s" : ""}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk Payment Status Change Dialog */}
      <Dialog open={showBulkPaymentStatusDialog} onOpenChange={setShowBulkPaymentStatusDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Change Payment Status</DialogTitle>
            <DialogDescription>
              Update payment status for {selectedOrders.size} selected order{selectedOrders.size !== 1 ? "s" : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="py-4">
            <Label htmlFor="bulk-payment-status">New Payment Status</Label>
            <Select value={bulkNewPaymentStatus} onValueChange={setBulkNewPaymentStatus}>
              <SelectTrigger id="bulk-payment-status" className="mt-2">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="success">Success</SelectItem>
                <SelectItem value="failed">Failed</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowBulkPaymentStatusDialog(false)}>
              Cancel
            </Button>
            <Button onClick={handleBulkPaymentStatus}>
              Update {selectedOrders.size} Order{selectedOrders.size !== 1 ? "s" : ""}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function AdminOrdersPage() {
  return (
    <AdminLayout>
      <Unauthenticated>
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <PackageIcon />
              </EmptyMedia>
              <EmptyTitle>Please sign in to access admin</EmptyTitle>
              <EmptyDescription>
                You need to be logged in to manage orders
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <SignInButton />
            </EmptyContent>
          </Empty>
        </Unauthenticated>
        <AuthLoading>
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-32 w-full" />
              ))}
            </div>
            <Skeleton className="h-96 w-full" />
          </div>
        </AuthLoading>
      <Authenticated>
        <AdminOrdersPageInner />
      </Authenticated>
    </AdminLayout>
  );
}
