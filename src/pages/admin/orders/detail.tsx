import { useQuery, useMutation, useAction } from "@/lib/firebase-hooks";
import { api } from "@/lib/firebase-api";
import { Button } from "@/components/ui/button.tsx";
import { Link, useParams } from "react-router-dom";
import { PackageIcon, ArrowLeftIcon, HeartIcon } from "lucide-react";
import { AdminLayout } from "@/components/admin-layout.tsx";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription, EmptyContent } from "@/components/ui/empty.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { Authenticated, Unauthenticated, AuthLoading } from "@/lib/firebase-hooks";
import { SignInButton } from "@/components/ui/signin.tsx";
import { toast } from "sonner";
import { useEffect, useState } from "react";
import type { Id } from "@/lib/firebase-api";

import { OrderHeader, type OrderStatus, type PaymentStatus } from "./_components/OrderHeader.tsx";
import { CustomerInfoCard, type CustomerFormData, type AddressFormData } from "./_components/CustomerInfoCard.tsx";
import { OrderItemsTable, type ItemFormEntry } from "./_components/OrderItemsTable.tsx";
import { ReturnPiecePanel } from "./_components/ReturnPiecePanel.tsx";
import { PaymentRefundPanel, type RefundFormData } from "./_components/PaymentRefundPanel.tsx";
import { ReferralPanel } from "./_components/ReferralPanel.tsx";
import { SourceCard } from "./_components/SourceCard.tsx";
import { ManualConfirmPanel } from "./_components/ManualConfirmPanel.tsx";
import { RtoClearancePanel } from "./_components/RtoClearancePanel.tsx";
import { UpiPaymentPanel } from "./_components/UpiPaymentPanel.tsx";
import { PhonePeRefundPanel } from "./_components/PhonePeRefundPanel.tsx";
import { PaymentTestPanel } from "./_components/PaymentTestPanel.tsx";
import { ShippingTrackingPanel, type ShippingFormData, type ManualTrackingFormData } from "./_components/ShippingTrackingPanel.tsx";
import { DelhiveryShipPanel } from "./_components/DelhiveryShipPanel.tsx";
import { openThankCards, thankCard } from "./_components/thank-cards.ts";
import { ShipmozoPanel } from "./_components/ShipmozoPanel.tsx";
import { PackageCard } from "./_components/PackageCard.tsx";
import { OrderNavigator } from "./_components/OrderNavigator.tsx";
import { OrderTimeline } from "./_components/OrderTimeline.tsx";
import { ReshipPanel } from "./_components/ReshipPanel.tsx";
import { CourierPanel } from "./_components/CourierPanel.tsx";
import { PackingVideoPanel } from "./_components/PackingVideoPanel.tsx";
import { RtoActionsPanel, type RtoActionFormData } from "./_components/RtoActionsPanel.tsx";
import { WhatsAppPanel, type EmailType } from "./_components/WhatsAppPanel.tsx";

function OrderDetailPageInner() {
  const { orderId } = useParams<{ orderId: string }>();

  // ── Queries ────────────────────────────────────────────────────────────────
  const order = useQuery(
    api.admin.orders.getOrderDetails,
    orderId ? { orderId: orderId as Id<"orders"> } : "skip"
  );
  const inventoryData = useQuery(
    api.admin.orders.getOrderVariantInventory,
    orderId && order && (order.status === "cancelled" || order.status === "rto")
      ? { orderId: orderId as Id<"orders"> }
      : "skip"
  );

  // ── Mutations & Actions ────────────────────────────────────────────────────
  const updateOrderStatus = useMutation(api.admin.orders.updateOrderStatus);
  const updatePaymentStatus = useMutation(api.admin.orders.updateOrderPaymentStatus);
  const updateShippingInfo = useMutation(api.admin.orders.updateShippingInfo);
  const sendOrderEmail = useMutation(api.admin.orders.sendOrderStatusEmail);
  const sendOrderWhatsApp = useMutation(api.admin.orders.sendOrderStatusWhatsApp);
  const updateOrderItems = useMutation(api.admin.orders.updateOrderItems);
  const createShipment = useAction(api.rapidshyp.createShipment);
  const createOrderOnly = useAction(api.rapidshyp.createRapidshypOrder);
  const cancelShipment = useAction(api.rapidshyp.cancelShipment);
  const restockInventory = useMutation(api.admin.orders.restockInventory);
  const saveManualTracking = useMutation(api.admin.manualTracking.saveManualTracking);
  const recordRtoAction = useMutation(api.admin.orders.recordRtoAction);

  // ── State ──────────────────────────────────────────────────────────────────
  const [editingShipping, setEditingShipping] = useState(false);
  const [shippingForm, setShippingForm] = useState<ShippingFormData>({
    awbNumber: "", trackingUrl: "", shippingStatus: "",
  });

  const [showEmailDialog, setShowEmailDialog] = useState(false);
  const [emailDialogData, setEmailDialogData] = useState<{
    newStatus?: string; oldStatus?: string; isPaymentStatus?: boolean;
  }>({});
  const [selectedEmailType, setSelectedEmailType] = useState<EmailType>("order_confirmed");
  const [sendingEmail, setSendingEmail] = useState(false);
  const [sendWhatsApp, setSendWhatsApp] = useState(true);

  const [showEditCustomerDialog, setShowEditCustomerDialog] = useState(false);
  const [showEditAddressDialog, setShowEditAddressDialog] = useState(false);
  const [showEditItemsDialog, setShowEditItemsDialog] = useState(false);
  const [customerForm, setCustomerForm] = useState<CustomerFormData>({ fullName: "", phone: "", email: "" });
  const [addressForm, setAddressForm] = useState<AddressFormData>({
    addressLine1: "", addressLine2: "", city: "", state: "", pincode: "",
  });
  const [itemsForm, setItemsForm] = useState<ItemFormEntry[]>([]);

  const [creatingShipment, setCreatingShipment] = useState(false);
  const [creatingOrderOnly, setCreatingOrderOnly] = useState(false);
  const [cancellingShipment, setCancellingShipment] = useState(false);
  const [showCancelDialog, setShowCancelDialog] = useState(false);
  const [showRestockDialog, setShowRestockDialog] = useState(false);
  const [showRefundDialog, setShowRefundDialog] = useState(false);
  const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set());
  const [isRestocking, setIsRestocking] = useState(false);
  const [isRefunding, setIsRefunding] = useState(false);
  const [refundForm, setRefundForm] = useState<RefundFormData>({ amount: "", reason: "" });

  const [showManualTrackingDialog, setShowManualTrackingDialog] = useState(false);
  const [manualTrackingForm, setManualTrackingForm] = useState<ManualTrackingFormData>({
    trackingNumber: "", courierCompany: "",
  });
  const [isSavingManualTracking, setIsSavingManualTracking] = useState(false);

  const [showRtoActionDialog, setShowRtoActionDialog] = useState(false);
  const [rtoActionForm, setRtoActionForm] = useState<RtoActionFormData>({
    actionType: "resolved", notes: "", newOrderNumber: "",
  });
  const [isRecordingRtoAction, setIsRecordingRtoAction] = useState(false);

  // ── Handlers ───────────────────────────────────────────────────────────────

  const handleStatusChange = async (status: OrderStatus) => {
    if (!orderId || !order) return;
    try {
      const oldStatus = order.status;
      const result: any = await updateOrderStatus({ orderId: orderId as Id<"orders">, status });
      /*
       * The server decides whether the move is legal, so a refusal is a normal
       * answer and is shown as one. This used to read `result.whatsappErrors`
       * off a string, so the else branch always ran and the toast claimed a
       * WhatsApp message had gone out on every change — none ever had.
       */
      if (result?.blockedCount > 0) {
        /*
         * Refused, not forbidden. The graph exists to stop a courier event
         * walking an order backwards, and it cannot tell that apart from a
         * person correcting a mistake — so the person is offered the move,
         * and taking it is recorded on the order as an override.
         */
        toast.warning(result.message || "That status change is not allowed", {
          duration: 12000,
          action: {
            label: "Do it anyway",
            onClick: async () => {
              try {
                const forced: any = await updateOrderStatus({
                  orderId: orderId as Id<"orders">, status, force: true,
                } as any);
                toast.success(forced?.message || `Status set to ${status}`);
              } catch {
                toast.error("Could not change the status");
              }
            },
          },
        });
        return;
      }
      toast.success(result?.message || `Status set to ${status}`);
      let defaultEmailType: EmailType = "order_confirmed";
      if (status === "processing") defaultEmailType = "order_confirmed";
      else if (status === "shipped") defaultEmailType = "order_dispatched";
      else if (status === "delivered") defaultEmailType = "order_delivered";
      else if (status === "cancelled") defaultEmailType = "order_cancelled";
      setSelectedEmailType(defaultEmailType);
      setEmailDialogData({ newStatus: status, oldStatus, isPaymentStatus: false });
      setSendWhatsApp(true);
      setShowEmailDialog(true);
    } catch {
      toast.error("Failed to update status");
    }
  };

  const handlePaymentStatusChange = async (paymentStatus: PaymentStatus) => {
    if (!orderId || !order) return;
    // Marks a refund already made elsewhere; the PhonePe panel sends money and sets this itself.
    const refunded = paymentStatus === "refunded" && order.paymentStatus !== "refunded";
    const cancels = refunded && ["pending_payment", "payment_verification", "processing", "ready_to_ship"].includes(order.status);
    if (refunded && !confirm(`Sirf "Refunded" mark hoga, paisa nahi bhejega. Paisa bhejne ke liye neeche "Refund via PhonePe" use karo.${cancels ? "\n\nOrder cancel bhi ho jayega, stock wapas aayega, aur customer ko cancel ka message jayega." : ""}`)) return;
    try {
      const oldPaymentStatus = order.paymentStatus;
      await updatePaymentStatus({ orderId: orderId as Id<"orders">, paymentStatus });
      if (cancels) await updateOrderStatus({ orderId: orderId as Id<"orders">, status: "cancelled", reason: "Marked as refunded", notify: true } as any);
      toast.success("Payment status updated");
      if (paymentStatus === "failed") {
        setSelectedEmailType("payment_failed");
        setEmailDialogData({ newStatus: paymentStatus, oldStatus: oldPaymentStatus, isPaymentStatus: true });
        setSendWhatsApp(true);
        setShowEmailDialog(true);
      }
    } catch (e: any) {
      toast.error(e?.message || "Failed to update payment status");
    }
  };

  const handleSendEmail = async () => {
    if (!orderId) return;
    setSendingEmail(true);
    try {
      let emailSent = false;
      let whatsappSent = false;
      await sendOrderEmail({ orderId: orderId as Id<"orders">, emailType: selectedEmailType });
      emailSent = true;
      if (sendWhatsApp) {
        try {
          await sendOrderWhatsApp({ orderId: orderId as Id<"orders">, whatsappType: selectedEmailType });
          whatsappSent = true;
        } catch (whatsappError) {
          console.error("WhatsApp send failed:", whatsappError);
          toast.warning("Email sent, but WhatsApp notification failed");
        }
      }
      if (emailSent && whatsappSent) toast.success("Email and WhatsApp sent successfully!");
      else if (emailSent) toast.success("Email sent successfully!");
      setShowEmailDialog(false);
    } catch {
      toast.error("Failed to send email");
    } finally {
      setSendingEmail(false);
    }
  };

  /*
   * Saved on the server (updateOrderCustomer): name and phone onto the
   * shipping address, and a changed email re-files the order so the customer
   * finds it by signing in with the new address (functions/src/orderEmail.ts).
   */
  const handleUpdateCustomerInfo = async () => {
    if (!orderId || !order) return;
    const before = String(order.email || order.customerEmail || order.guestEmail || "").trim().toLowerCase();
    const email = String(customerForm.email || "").trim().toLowerCase();
    const emailChanged = !!email && email !== before;
    const resend = emailChanged && confirm(`Send the order confirmation to ${email} as well?`);
    try {
      const { getFunctions, httpsCallable } = await import("firebase/functions");
      const res: any = (await httpsCallable(getFunctions(), "updateOrderCustomer")({
        orderId, fullName: customerForm.fullName, phone: customerForm.phone, email, resend,
      })).data;
      const e = res?.email;
      toast.success(
        !emailChanged ? "Customer information updated"
          : `Email changed to ${email}. ${e?.linkedToAccount ? "Linked to their account — it's in their orders now." : "They'll see the order once they sign in with this email."}${e?.resent ? " Confirmation sent." : ""}`,
        { duration: 8000 },
      );
      setShowEditCustomerDialog(false);
    } catch (err: any) {
      toast.error(err?.message || "Failed to update customer information");
    }
  };

  const handleUpdateShippingAddress = async () => {
    if (!orderId) return;
    try {
      const { getFunctions, httpsCallable } = await import("firebase/functions");
      await httpsCallable(getFunctions(), "updateOrderAddress")({ orderId: String(orderId), ...addressForm });
      toast.success("Shipping address updated");
      setShowEditAddressDialog(false);
    } catch (err: any) {
      toast.error(`Failed to update shipping address${err?.message ? `: ${err.message}` : ""}`);
    }
  };

  /*
   * Through the server (orderItems.ts replaceOrderItems), not a straight write:
   * the old lines' material goes back to stock and the new lines' comes off.
   */
  const [savingItems, setSavingItems] = useState(false);
  const handleUpdateOrderItems = async (reason: string) => {
    if (!orderId) return;
    setSavingItems(true);
    try {
      const { getFunctions, httpsCallable } = await import("firebase/functions");
      const r: any = (await httpsCallable(getFunctions(), "replaceOrderItems")({ orderId, items: itemsForm, reason })).data;
      const stock = r.returned?.length || r.took?.length ? ` · stock: ${r.returned?.length || 0} returned, ${r.took?.length || 0} taken` : "";
      toast.success(`Order items updated${stock}${r.totalChanged ? ` · COD amount changed by ₹${r.itemsTotalDiff}` : r.itemsTotalDiff ? ` · goods differ by ₹${r.itemsTotalDiff} (prepaid total unchanged)` : ""}`);
      setShowEditItemsDialog(false);
    } catch (e: any) {
      toast.error(e?.message || "Failed to update order items");
    } finally { setSavingItems(false); }
  };

  const handleShippingUpdate = async () => {
    if (!orderId) return;
    try {
      await updateShippingInfo({ orderId: orderId as Id<"orders">, ...shippingForm });
      toast.success("Shipping information updated");
      setEditingShipping(false);
      setShippingForm({ awbNumber: "", trackingUrl: "", shippingStatus: "" });
    } catch {
      toast.error("Failed to update shipping info");
    }
  };

  // The order in RapidShyp with no courier chosen, to process there by hand.
  const handleCreateOrderOnly = async () => {
    if (!orderId) return;
    setCreatingOrderOnly(true);
    try {
      const result: any = await createOrderOnly({ orderId });
      toast.success(result?.message || "Order created in RapidShyp");
    } catch (error) {
      const e = error && typeof error === "object" && "data" in error ? (error.data as any) : null;
      toast.error(e?.message || (error instanceof Error ? error.message : "Could not create the order"), { duration: 10000 });
    } finally {
      setCreatingOrderOnly(false);
    }
  };

  const handleCreateShipment = async () => {
    if (!orderId) return;
    setCreatingShipment(true);
    try {
      const result = await createShipment({ orderId: orderId as Id<"orders"> });
      if (result.success) {
        toast.success(`Shipment created! AWB: ${result.awbNumber}`);
      } else {
        toast.error("Failed to create shipment");
      }
    } catch (error) {
      let errorMessage = "Failed to create shipment";
      let errorDetails = "";
      if (error && typeof error === "object" && "data" in error) {
        const e = error.data as { message?: string; code?: string };
        errorMessage = e.message || errorMessage;
        errorDetails = e.code || "";
      } else if (error instanceof Error) {
        errorMessage = error.message;
      }
      toast.error(errorMessage, {
        description: errorDetails ? `Error code: ${errorDetails}` : undefined,
        duration: 10000,
      });
    } finally {
      setCreatingShipment(false);
    }
  };

  const handleCancelShipment = async () => {
    if (!orderId) return;
    setCancellingShipment(true);
    try {
      const result = await cancelShipment({ orderId: orderId as Id<"orders"> });
      if (result.success) {
        toast.success("Shipment cancelled successfully");
        setShowCancelDialog(false);
      } else {
        toast.error("Failed to cancel shipment");
      }
    } catch (error) {
      let errorMessage = "Failed to cancel shipment";
      let errorDetails = "";
      if (error && typeof error === "object" && "data" in error) {
        const e = error.data as { message?: string; code?: string };
        errorMessage = e.message || errorMessage;
        errorDetails = e.code || "";
      } else if (error instanceof Error) {
        errorMessage = error.message;
      }
      toast.error(errorMessage, {
        description: errorDetails ? `Error code: ${errorDetails}` : undefined,
        duration: 10000,
      });
    } finally {
      setCancellingShipment(false);
    }
  };

  const handleSelectAllItems = (checked: boolean) => {
    if (checked && order) setSelectedItems(new Set((order.items ?? []).map((i: any) => i.variant)));
    else setSelectedItems(new Set());
  };

  const handleSelectItem = (sku: string, checked: boolean) => {
    const next = new Set(selectedItems);
    if (checked) next.add(sku); else next.delete(sku);
    setSelectedItems(next);
  };

  const handleRestock = async () => {
    if (!orderId || !order) return;
    setIsRestocking(true);
    try {
      const itemsToRestock = (order.items ?? [])
        .filter((item: any) => selectedItems.has(item.variant))
        .map((item: any) => ({ variant: item.variant, quantity: item.quantity }));
      const result = await restockInventory({ orderId: orderId as Id<"orders">, itemsToRestock });
      if (result.success) {
        toast.success(`Successfully restocked ${itemsToRestock.length} item(s)`);
        setShowRestockDialog(false);
        setSelectedItems(new Set());
      } else {
        const failed = result.results.filter((r) => !r.success);
        toast.error(`Failed to restock ${failed.length} item(s)`, {
          description: failed.map((r) => `${r.sku}: ${r.error}`).join(", "),
        });
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to restock inventory");
    } finally {
      setIsRestocking(false);
    }
  };

  const handleRefund = async () => {
    if (!orderId || !order) return;
    const amount = parseFloat(refundForm.amount);
    if (isNaN(amount) || amount <= 0) { toast.error("Please enter a valid refund amount"); return; }
    if (amount > order.total) { toast.error(`Refund amount cannot exceed order total (₹${order.total})`); return; }
    setIsRefunding(true);
    try {
      // Straight to the callable: the generic mutation router took "orders" from
      // admin.orders.refundToWallet as the function name and reached nothing.
      const { getFunctions, httpsCallable } = await import("firebase/functions");
      const result: any = (await httpsCallable(getFunctions(), "refundToWallet")({
        orderId: String(orderId),
        refundAmount: amount,
        refundReason: refundForm.reason || undefined,
      })).data;
      if (result.success) {
        toast.success(`Successfully refunded ₹${amount} to customer's wallet`);
        setShowRefundDialog(false);
        setRefundForm({ amount: "", reason: "" });
      }
    } catch (error) {
      let msg = "Failed to process refund";
      if (error && typeof error === "object" && "data" in error) {
        const e = error.data as { message?: string };
        msg = e.message || msg;
      } else if (error instanceof Error) {
        msg = error.message;
      }
      toast.error(msg);
    } finally {
      setIsRefunding(false);
    }
  };

  const handleSaveManualTracking = async () => {
    if (!orderId) return;
    if (!manualTrackingForm.trackingNumber.trim()) { toast.error("Tracking number is required"); return; }
    if (!manualTrackingForm.courierCompany.trim()) { toast.error("Courier company is required"); return; }
    setIsSavingManualTracking(true);
    try {
      const result = await saveManualTracking({
        orderId: orderId as Id<"orders">,
        trackingNumber: manualTrackingForm.trackingNumber,
        courierCompany: manualTrackingForm.courierCompany,
        trackingUrl: manualTrackingForm.trackingUrl || "",
      });
      if (result.success) {
        toast.success(result.message || "Manual tracking saved", { duration: 6000 });
        setShowManualTrackingDialog(false);
        setManualTrackingForm({ trackingNumber: "", courierCompany: "", trackingUrl: "" });
      }
    } catch (error) {
      let msg = "Failed to save manual tracking";
      if (error && typeof error === "object" && "data" in error) {
        const e = error.data as { message?: string };
        msg = e.message || msg;
      } else if (error instanceof Error) {
        msg = error.message;
      }
      toast.error(msg);
    } finally {
      setIsSavingManualTracking(false);
    }
  };

  const handleRecordRtoAction = async () => {
    if (!orderId) return;
    if (rtoActionForm.actionType === "resent" && !rtoActionForm.newOrderNumber.trim()) {
      toast.error("New order number is required for 'Resent' action");
      return;
    }
    setIsRecordingRtoAction(true);
    try {
      const result = await recordRtoAction({
        orderId: orderId as Id<"orders">,
        actionType: rtoActionForm.actionType,
        notes: rtoActionForm.notes || undefined,
        newOrderNumber: rtoActionForm.newOrderNumber || undefined,
      });
      if (result.success) {
        const labels = { restocked: "Inventory Restocked", resent: "Package Resent", resolved: "Marked as Resolved" };
        toast.success(`RTO action recorded: ${labels[result.actionType]}`);
        setShowRtoActionDialog(false);
        setRtoActionForm({ actionType: "resolved", notes: "", newOrderNumber: "" });
      }
    } catch (error) {
      let msg = "Failed to record RTO action";
      if (error && typeof error === "object" && "data" in error) {
        const e = error.data as { message?: string };
        msg = e.message || msg;
      } else if (error instanceof Error) {
        msg = error.message;
      }
      toast.error(msg);
    } finally {
      setIsRecordingRtoAction(false);
    }
  };

  // ── Loading / empty states ─────────────────────────────────────────────────

  if (order === undefined) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-12 w-full" />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <Skeleton className="h-96 w-full" />
          <Skeleton className="h-96 w-full" />
        </div>
      </div>
    );
  }

  if (!order) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon"><PackageIcon /></EmptyMedia>
          <EmptyTitle>Order not found</EmptyTitle>
          <EmptyDescription>
            This order does not exist or you don't have permission to view it
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Link to="/backend-skinly/orders"><Button>Back to Orders</Button></Link>
        </EmptyContent>
      </Empty>
    );
  }

  // `email` is where placeOrder writes it, and it was the one field not read
  // here — so every order placed through checkout showed "No email on this
  // order" while carrying one. The others are older orders' spellings.
  const orderEmail = order.email || order.user?.email || order.customerEmail || order.guestEmail;
  const rawShippingAddress =
    order.shippingAddress && typeof order.shippingAddress === "object"
      ? order.shippingAddress
      : order.customerInfo?.shippingAddress && typeof order.customerInfo.shippingAddress === "object"
        ? order.customerInfo.shippingAddress
        : {};
  const shippingAddress = {
    fullName: "",
    phone: "",
    addressLine1: "",
    addressLine2: "",
    city: "",
    state: "",
    pincode: "",
    ...rawShippingAddress,
  };
  const creationTime = order._creationTime ?? order.createdAt;

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <div className="admin-brandy space-y-6">
      {/* Back */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link to="/backend-skinly/orders">
          <Button variant="outline" size="sm">
            <ArrowLeftIcon className="size-4 mr-2" />
            Back to Orders
          </Button>
        </Link>
        {/* Step to the order placed just after or before this one. */}
        <OrderNavigator createdAt={Number((order as any).createdAt) || undefined} />

        {/* The customer's own order page — the same document id, opened as they see it. */}
        {orderId && (
          <a href={`/orders/${orderId}`} target="_blank" rel="noopener noreferrer">
            <Button variant="outline" size="sm">View as customer ↗</Button>
          </a>
        )}
      </div>

      {/* Header: order number + status dropdowns */}
      <OrderHeader
        orderNumber={order.orderNumber || order.checkoutRef || "Unpaid checkout"}
        invoiceNumber={order.invoiceNumber}
        creationTime={creationTime}
        status={order.status}
        paymentStatus={order.paymentStatus}
        onStatusChange={handleStatusChange}
        onPaymentStatusChange={handlePaymentStatusChange}
      />

      <AddOnAdminBanner order={order} />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left column */}
        <div className="lg:col-span-2 space-y-6">
          <OrderItemsTable
            items={order.items as any}
            orderNumber={order.orderNumber || (order as any).checkoutRef}
            showEditItemsDialog={showEditItemsDialog}
            itemsForm={itemsForm}
            onOpenEditItems={() => { setItemsForm([...(order.items ?? [])]); setShowEditItemsDialog(true); }}
            onCloseEditItems={() => setShowEditItemsDialog(false)}
            onItemsFormChange={setItemsForm}
            onSaveItems={handleUpdateOrderItems}
            savingItems={savingItems}
          />

          <ReturnPiecePanel order={order} />

          <PackingVideoPanel order={order} />

          {orderId && <CourierPanel order={order} orderId={orderId} />}

          {orderId && <ReshipPanel order={order} orderId={orderId} />}

          {orderId && (
            <PackageCard orderId={orderId} override={(order as any).packageOverride} locked={!!order.awbNumber} />
          )}

          <Button type="button" variant="outline" className="w-full" onClick={() => openThankCards([thankCard(order)])}>
            <HeartIcon className="mr-2 size-4" /> Thank-you card
          </Button>

          <ShipmozoPanel order={order} />

          {orderId && (
            <DelhiveryShipPanel
              // A new package measure asks Delhivery for a fresh rate.
              key={JSON.stringify((order as any).packageOverride || {})}
              orderId={orderId}
              awbNumber={order.awbNumber}
              shippingProvider={(order as any).shippingProvider}
              orderStatus={order.status}
            />
          )}

          <ShippingTrackingPanel
            awbNumber={order.awbNumber}
            trackingUrl={order.trackingUrl}
            shippingStatus={order.shippingStatus}
            courierName={order.courierName}
            labelUrl={order.labelUrl}
            manualTrackingNumber={order.manualTrackingNumber}
            manualCourierCompany={order.manualCourierCompany}
            orderStatus={order.status}
            creatingShipment={creatingShipment}
            creatingOrderOnly={creatingOrderOnly}
            onCreateOrderOnly={handleCreateOrderOnly}
            rapidshypOrderId={(order as any)?.rapidshypOrderId}
            cancellingShipment={cancellingShipment}
            onCreateShipment={handleCreateShipment}
            editingShipping={editingShipping}
            shippingForm={shippingForm}
            onOpenEditShipping={() => {
              setShippingForm({
                awbNumber: order.awbNumber || "",
                trackingUrl: order.trackingUrl || "",
                shippingStatus: order.shippingStatus || "",
              });
              setEditingShipping(true);
            }}
            onCloseEditShipping={setEditingShipping}
            onShippingFormChange={setShippingForm}
            onSaveShipping={handleShippingUpdate}
            showCancelDialog={showCancelDialog}
            onOpenCancelDialog={setShowCancelDialog}
            onConfirmCancelShipment={handleCancelShipment}
            showManualTrackingDialog={showManualTrackingDialog}
            manualTrackingForm={manualTrackingForm}
            isSavingManualTracking={isSavingManualTracking}
            onOpenManualTracking={() => {
              setManualTrackingForm({
                trackingNumber: order.manualTrackingNumber || "",
                courierCompany: order.manualCourierCompany || "",
                trackingUrl: order.manualTrackingUrl || "",
              });
              setShowManualTrackingDialog(true);
            }}
            onCloseManualTracking={(open) => setShowManualTrackingDialog(open)}
            onManualTrackingFormChange={setManualTrackingForm}
            onSaveManualTracking={handleSaveManualTracking}
          />

          <OrderTimeline order={order as any} />

          <RtoActionsPanel
            orderStatus={order.status}
            inventoryData={inventoryData}
            restockingHistory={order.restockingHistory}
            showRestockDialog={showRestockDialog}
            selectedItems={selectedItems}
            isRestocking={isRestocking}
            onOpenRestock={() => { setSelectedItems(new Set((order.items ?? []).map((i: any) => i.variant))); setShowRestockDialog(true); }}
            onCloseRestock={() => { setShowRestockDialog(false); setSelectedItems(new Set()); }}
            onSelectAll={handleSelectAllItems}
            onSelectItem={handleSelectItem}
            onConfirmRestock={handleRestock}
            rtoActions={order.rtoActions}
            showRtoActionDialog={showRtoActionDialog}
            rtoActionForm={rtoActionForm}
            isRecordingRtoAction={isRecordingRtoAction}
            onOpenRtoAction={() => setShowRtoActionDialog(true)}
            onCloseRtoAction={() => {
              setShowRtoActionDialog(false);
              setRtoActionForm({ actionType: "resolved", notes: "", newOrderNumber: "" });
            }}
            onRtoActionFormChange={setRtoActionForm}
            onConfirmRtoAction={handleRecordRtoAction}
          />
        </div>

        {/* Right column */}
        <div className="space-y-6">
          <CustomerInfoCard
            shippingAddress={shippingAddress}
            orderNumber={(order as any).orderNumber}
            email={orderEmail}
            showEditCustomerDialog={showEditCustomerDialog}
            customerForm={customerForm}
            onOpenEditCustomer={() => {
              setCustomerForm({
                fullName: shippingAddress.fullName,
                phone: shippingAddress.phone,
                email: orderEmail || "",
              });
              setShowEditCustomerDialog(true);
            }}
            onCloseEditCustomer={() => setShowEditCustomerDialog(false)}
            onCustomerFormChange={setCustomerForm}
            onSaveCustomer={handleUpdateCustomerInfo}
            showEditAddressDialog={showEditAddressDialog}
            addressForm={addressForm}
            onOpenEditAddress={() => {
              setAddressForm({
                addressLine1: shippingAddress.addressLine1,
                addressLine2: shippingAddress.addressLine2 || "",
                city: shippingAddress.city,
                state: shippingAddress.state,
                pincode: shippingAddress.pincode,
              });
              setShowEditAddressDialog(true);
            }}
            onCloseEditAddress={() => setShowEditAddressDialog(false)}
            onAddressFormChange={setAddressForm}
            onSaveAddress={handleUpdateShippingAddress}
          />

          <UpiPaymentPanel order={order} />
          <PhonePeRefundPanel order={order} />
          <RtoClearancePanel order={order} />
          <ManualConfirmPanel order={order} />
          <SourceCard attribution={(order as any).attribution} tracking={(order as any).tracking} metaCapi={(order as any).metaCapi} />
          <PaymentTestPanel order={order} />

          {(order as any).referred && <ReferralPanel orderId={String(order._id)} />}

          <PaymentRefundPanel
            paymentMethod={order.paymentMethod}
            total={order.total}
            subtotal={order.subtotal}
            shippingFee={order.shippingFee}
            codFee={order.codFee}
            couponDiscount={(order as any).couponDiscount ?? (order as any).discountAmount}
            couponCode={(order as any).couponCode}
            referralDiscount={(order as any).referralDiscount}
            walletUsed={(order as any).walletUsed}
            prepaidAmount={order.prepaidAmount}
            codAmount={order.codAmount}
            totalGstAmount={order.totalGstAmount}
            cgstAmount={order.cgstAmount}
            sgstAmount={order.sgstAmount}
            cgstRate={order.cgstRate}
            sgstRate={order.sgstRate}
            igstAmount={order.igstAmount}
            igstRate={order.igstRate}
            refundedToWallet={order.refundedToWallet}
            refundAmount={order.refundAmount}
            refundedAt={order.refundedAt}
            refundedBy={order.refundedBy}
            refundReason={order.refundReason}
            orderStatus={order.status}
            showRefundDialog={showRefundDialog}
            refundForm={refundForm}
            isRefunding={isRefunding}
            onOpenRefund={() => { setRefundForm({ amount: order.total.toString(), reason: "" }); setShowRefundDialog(true); }}
            onCloseRefund={() => setShowRefundDialog(false)}
            onRefundFormChange={setRefundForm}
            onConfirmRefund={handleRefund}
          />
        </div>
      </div>

      {/* Email / WhatsApp notification dialog */}
      <WhatsAppPanel
        showEmailDialog={showEmailDialog}
        emailDialogData={emailDialogData}
        selectedEmailType={selectedEmailType}
        sendingEmail={sendingEmail}
        sendWhatsApp={sendWhatsApp}
        onCloseEmailDialog={() => setShowEmailDialog(false)}
        onEmailTypeChange={setSelectedEmailType}
        onSendWhatsAppChange={setSendWhatsApp}
        onSendEmail={handleSendEmail}
      />
    </div>
  );
}

/**
 * An add-on and its parent travel together: the add-on is packed into the
 * parent's parcel and takes its tracking (functions/src/addOns.ts).
 */
function AddOnAdminBanner({ order }: { order: any }) {
  const [kids, setKids] = useState<any[]>([]);
  const ids: string[] = Array.isArray(order?.addOnOrderIds) ? order.addOnOrderIds : [];
  useEffect(() => {
    if (!ids.length) { setKids([]); return; }
    let live = true;
    import("firebase/firestore").then(async ({ doc, getDoc }) => {
      const { db } = await import("@/lib/firebase-db");
      const rows = await Promise.all(ids.map((id) => getDoc(doc(db, "orders", id)).then((d) => ({ _id: d.id, ...(d.data() as any) }))));
      if (live) setKids(rows.filter((k) => k.orderNumber && k.paymentStatus !== "failed" && k.status !== "pending_payment"));
    });
    return () => { live = false; };
  }, [ids.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  if (order?.addOnTo) {
    return (
      <div className="rounded-xl border-2 border-amber-400 bg-amber-50 p-4 text-sm text-amber-950">
        <b>Add-on to {order.parentOrderNumber || "another order"}.</b> Pack these items in that parcel — do not ship this order on its own.
        It takes that order's tracking automatically.{" "}
        <Link className="font-semibold underline" to={`/backend-skinly/orders/${order.addOnTo}`}>Open {order.parentOrderNumber || "the order"} →</Link>
      </div>
    );
  }
  if (!kids.length) return null;
  return (
    <div className="rounded-xl border-2 border-amber-400 bg-amber-50 p-4 text-sm text-amber-950">
      <b>The customer added items after ordering — pack them in this parcel:</b>
      <ul className="mt-1.5 list-disc pl-5">
        {kids.map((k) => (
          <li key={k._id}>
            <Link className="font-semibold underline" to={`/backend-skinly/orders/${k._id}`}>{k.orderNumber}</Link>:{" "}
            {(k.items || []).map((it: any) => `${it.productTitle}${it.phoneModel ? ` (${it.phoneModel})` : ""}${it.variant && !/charger skin|default/i.test(it.variant) ? ` · ${it.variant}` : ""}`).join(", ")}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function OrderDetailPage() {
  return (
    <AdminLayout>
      <Unauthenticated>
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon"><PackageIcon /></EmptyMedia>
            <EmptyTitle>Please sign in to access admin</EmptyTitle>
            <EmptyDescription>You need to be logged in to view order details</EmptyDescription>
          </EmptyHeader>
          <EmptyContent><SignInButton /></EmptyContent>
        </Empty>
      </Unauthenticated>
      <AuthLoading>
        <div className="space-y-6">
          <Skeleton className="h-12 w-full" />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <Skeleton className="h-96 w-full" />
            <Skeleton className="h-96 w-full" />
          </div>
        </div>
      </AuthLoading>
      <Authenticated>
        <OrderDetailPageInner />
      </Authenticated>
    </AdminLayout>
  );
}
