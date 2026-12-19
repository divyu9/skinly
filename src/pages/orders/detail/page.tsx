import { useQuery, useMutation, useAction } from "@/lib/firebase-hooks";
import { UpiPayBox } from "@/components/upi-pay-box.tsx";
import { api } from "@/lib/firebase-api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Link, useParams, useNavigate } from "react-router-dom";
import { PackageIcon, TruckIcon, MapPinIcon, CreditCardIcon, ChevronLeftIcon, RefreshCwIcon, AlertTriangleIcon, StarIcon } from "lucide-react";
import { Separator } from "@/components/ui/separator.tsx";
import type { Id } from "@/lib/firebase-api";
import { toast } from "sonner";
import { useState, useCallback, useEffect } from "react";
import { BrandLogo } from "@/components/brand-logo.tsx";
import { PackedForYou } from "@/components/packed-for-you.tsx";
import { OrderItemImage } from "@/components/order-item-image.tsx";
import { OrderTrackingHistory } from "@/components/order-tracking-history.tsx";
import { PackingVideo } from "@/components/packing-video.tsx";
import { ReviewRewardCta } from "@/components/review-reward-cta.tsx";
import { AddToParcel, AddOnOfBanner } from "@/components/add-to-parcel.tsx";
import { OrderProgress } from "@/components/order-progress.tsx";
import { trackPurchaseOnce, trackPaymentIssue, isCancelCode } from "@/lib/analytics.ts";

import { orderLabel, orderStatusLabel, STATUS_BADGE } from "@/lib/order-label.ts";
import { resumePayment, paymentErrorMessage } from "@/lib/resume-payment.ts";
// PhonePe TypeScript declarations
declare global {
  interface Window {
    PhonePeCheckout?: {
      transact: (config: {
        tokenUrl: string;
        callback: (response: 'USER_CANCEL' | 'CONCLUDED') => void;
        type: 'IFRAME';
      }) => void;
      closePage: () => void;
    };
  }
}

/**
 * Where a hand-entered shipment can be followed: the link the admin typed, or,
 * for a courier we know, its tracking page built from the number.
 */
/** What the customer chose to cover: the line's own coverage ("full_body_wrap"), in their words. */
function coverageLabel(item: any): string | null {
  const c = String(item?.coverage || "").toLowerCase();
  if (c === "full_body_wrap") return "Full Body Wrap";
  if (c === "only_back") return "Only Back";
  return null;
}

/*
 * The variant, when it is a real choice (a laptop's "Only Top", a tablet's
 * "Back + Front Bezel + Charger"). "Default" and a phone's "Back Skin" are our
 * catalogue's names, not something the customer picked — coverage says that.
 */
function customerVariant(item: any): string | null {
  const v = String(item?.variant || "").trim();
  if (!v || /^default( title)?$/i.test(v)) return null;
  if (/^back skin$/i.test(v) && coverageLabel(item)) return null;
  return v;
}

/** Whether the courier's scans are on the order (webhook / Delhivery sync), so the history shows. */
const hasScans = (order: any) => Array.isArray(order?.trackScans) && order.trackScans.some((x: any) => x?.at && x?.scan);

/** The courier's tracking page: the stored link, else one built from the AWB. */
function courierTrackUrl(order: any): string | null {
  if (/^https?:\/\//i.test(String(order?.trackingUrl || ""))) return String(order.trackingUrl);
  const awb = encodeURIComponent(String(order?.awbNumber || "").trim());
  if (!awb) return null;
  return order?.shippingProvider === "delhivery"
    ? `https://www.delhivery.com/track-v2/package/${awb}`
    : `https://app.rapidshyp.com/t/${awb}`;
}

function manualTrackUrl(order: any): string | null {
  const typed = String(order?.manualTrackingUrl || "").trim();
  if (/^https?:\/\//i.test(typed)) return typed;
  const n = encodeURIComponent(String(order?.manualTrackingNumber || "").trim());
  if (!n) return null;
  const c = String(order?.manualCourierCompany || "").toLowerCase();
  if (c.includes("delhivery")) return `https://www.delhivery.com/track-v2/package/${n}`;
  if (c.includes("blue") && c.includes("dart")) return `https://www.bluedart.com/web/guest/trackdartresult?trackFor=0&trackNo=${n}`;
  if (c.includes("dtdc")) return `https://www.dtdc.in/trace.asp?strCnno=${n}`;
  if (c.includes("india post") || c.includes("speed post")) return `https://www.indiapost.gov.in/_layouts/15/dop.portal.tracking/trackconsignment.aspx`;
  return null;
}

function OrderDetailPageInner() {
  const { orderId } = useParams<{ orderId: string }>();
  const navigate = useNavigate();
  const order = useQuery(
    api.orders.getOrderPublic,
    orderId ? { orderId: orderId as Id<"orders"> } : "skip"
  );
  const inventoryCheck = useQuery(
    api.orders.checkOrderInventory,
    orderId && order?.paymentStatus === "failed" ? { orderId: orderId as Id<"orders"> } : "skip"
  );
  
  const initiatePayment = useAction(api.phonepe.initiatePayment);
  const checkPaymentStatus = useAction(api.phonepe.checkPaymentStatus);
  const updatePaymentStatus = useMutation(api.orders.updatePaymentStatus);
  
  const [isRetrying, setIsRetrying] = useState(false);
  const [currentMerchantTxnId, setCurrentMerchantTxnId] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const maxRetries = 5;

  // One colour table, shared with the admin. This one listed "confirmed",
  // which nothing has ever written, and knew none of the shipping stages, so
  // an order out for delivery showed up in no colour at all.
  const getStatusColor = (status: string) => STATUS_BADGE[status] || "";

  const formatDate = (timestamp?: number) => {
    if (!timestamp) return "N/A";
    return new Date(timestamp).toLocaleDateString("en-IN", {
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  // PhonePe payment callback handler
  const handlePhonePeCallback = useCallback(async (response: 'USER_CANCEL' | 'CONCLUDED') => {
    console.log("PhonePe callback received:", response);
    
    if (response === 'USER_CANCEL') {
      // User cancelled payment
      if (currentMerchantTxnId) {
        try {
          await updatePaymentStatus({
            merchantTransactionId: currentMerchantTxnId,
            paymentStatus: "failed",
          });
        } catch (error) {
          console.error("Failed to update payment status:", error);
        }
      }
      setIsRetrying(false);
      setRetryCount(0);
      toast.error("Payment cancelled");
      return;
    }
    
    if (response === 'CONCLUDED') {
      if (!currentMerchantTxnId) {
        toast.error("Unable to verify payment");
        setIsRetrying(false);
        return;
      }
      
      let currentRetry = 0;

      const verify = async () => {
        while (currentRetry < maxRetries) {
          currentRetry++;
          setRetryCount(currentRetry);
          try {
            const phonepeStatus = await checkPaymentStatus({
              merchantTransactionId: currentMerchantTxnId,
            });
            
            if (phonepeStatus.paymentStatus === "success") {
              setRetryCount(0);
              setIsRetrying(false);
              toast.success("Payment successful!");
              // Reload the page to show updated order
              window.location.reload();
              return;
            } else if (phonepeStatus.paymentStatus === "failed") {
              setRetryCount(0);
              setIsRetrying(false);
              toast.error("Payment failed");
              return;
            }
          } catch (error) {
            console.error("Error verifying payment:", error);
          }

          if (currentRetry >= maxRetries) {
            setIsRetrying(false);
            toast.error("Unable to verify payment. Please check your order status.");
            return;
          }

          await new Promise(resolve => setTimeout(resolve, 2000));
        }
      };

      verify();
    }
  }, [currentMerchantTxnId, checkPaymentStatus, updatePaymentStatus]);

  // The same order, on PhonePe again. This called orders.retryPayment, which
  // was never written on this backend, so the button failed for everyone.
  const handleRetryPayment = async () => {
    if (!orderId) return;
    setIsRetrying(true);
    try {
      const r = await resumePayment(orderId);
      if (r.alreadyPaid) {
        setIsRetrying(false);
        toast.success("This order is already paid.");
      }
    } catch (error) {
      setIsRetrying(false);
      toast.error(paymentErrorMessage(error));
    }
  };

  // The sale, reported to GA4 and the Meta Pixel once the order is confirmed (lib/analytics.ts).
  useEffect(() => { if (order) trackPurchaseOnce(order); }, [order]);
  // A failed or cancelled payment, with PhonePe's reason, from the browser that placed the order.
  useEffect(() => {
    const o: any = order;
    if (!o?._id || o.paymentStatus !== "failed") return;
    try { if (!localStorage.getItem(`skinly_placed_${o._id}`)) return; } catch { return; }
    const code = String(o.paymentFailureReason || o.paymentFailureCode || "unknown");
    trackPaymentIssue(isCancelCode(code) ? "cancelled" : "failed", code, `${o._id}-${o.paymentTransactionId || ""}`, Number(o.total) || undefined);
  }, [order]);

  if (order === undefined) {
    return (
      <div className="halftone min-h-screen flex items-center justify-center">
        <p className="text-muted-foreground">Loading order details...</p>
      </div>
    );
  }

  if (!order) {
    return (
      <div className="halftone min-h-screen flex items-center justify-center flex-col gap-4">
        <p className="text-xl font-semibold">Order not found</p>
        <p className="text-muted-foreground text-sm">This order may not exist or you may not have access to it.</p>
        <Link to="/orders"><Button variant="outline">View All Orders</Button></Link>
      </div>
    );
  }

  // Failed at PhonePe, or left there (the tab closed before it answered):
  // either way the order is waiting for its money and can be paid.
  // A direct-UPI clearance order is paid by UPI below, never through PhonePe.
  const canPay = order.paymentStatus !== "success" && order.paymentStatus !== "refunded" && order.paymentMethod !== "cod" && order.paymentMethod !== "upi_direct" && !order.isDeleted &&
    (order.paymentStatus === "failed" || order.status === "pending_payment");

  return (
    <div className="halftone min-h-screen">
      {/* Header */}
      <header className="border-b bg-card sticky top-0 z-50">
        <div className="container mx-auto px-4 py-4">
          <div className="flex items-center gap-4">
            <Link to="/orders">
              <Button variant="ghost" size="sm">
                <ChevronLeftIcon className="size-4 mr-2" />
                Back to Orders
              </Button>
            </Link>
            <BrandLogo type="header" imgClassName="h-12" />
          </div>
        </div>
      </header>

      <div className="container mx-auto px-4 py-8 max-w-5xl">
        {(order as any).paymentMethod === "upi_direct" && (order as any).upiPay && order.paymentStatus !== "success" && order.paymentStatus !== "refunded"
          && order.status !== "cancelled" && !order.isDeleted && (
          <div className="mb-6">
            <UpiPayBox orderId={String(order._id)} upiPay={(order as any).upiPay} utr={(order as any).upiUtr} submittedAt={(order as any).upiSubmittedAt} />
          </div>
        )}
        {/* Order Header */}
        <div className="mb-8">
          <div className="flex items-start justify-between mb-4">
            <div>
              <h1 className="text-3xl font-bold mb-2">Order Details</h1>
              <p className="text-lg text-muted-foreground">
                {orderLabel(order)}
              </p>
              <p className="text-sm text-muted-foreground">
                Placed on {formatDate(order.createdAt || order._creationTime)}
              </p>
            </div>
            <div className="flex flex-col items-end gap-2">
              <Badge className={`${getStatusColor(order.status || "")} text-base px-4 py-2`}>
                {orderStatusLabel(order.status)}
              </Badge>
              {order.paymentStatus === "failed" && (
                <Badge variant="outline" className="bg-red-500/10 text-red-600 border-red-500/20">
                  Payment Failed
                </Badge>
              )}
            </div>
          </div>
          
          <OrderProgress status={order.status} />

          {/* The one review prompt: what a review earns, for a delivered order. */}
          {orderId && <ReviewRewardCta order={order} orderId={orderId} />}

          {/* Before it is packed: add-ons that fit, in the same parcel. */}
          {orderId && <AddToParcel order={order} orderId={orderId} />}
          <AddOnOfBanner order={order} />

          {canPay && (
            <div className="p-4 bg-amber-500/10 border border-amber-500/20 rounded-lg">
              <div className="flex items-start gap-3">
                <AlertTriangleIcon className="size-5 text-amber-600 mt-0.5 shrink-0" />
                <div className="flex-1">
                  <p className="font-medium text-amber-900 dark:text-amber-100 mb-1">
                    Payment was not completed
                  </p>
                  <p className="text-sm text-amber-700 dark:text-amber-300 mb-3 md:mb-0">
                    You can retry payment for this order. We'll check inventory availability before processing.
                  </p>
                  {/* Mobile: Show retry button below text */}
                  <Button
                    className="w-full md:hidden mt-2"
                    onClick={handleRetryPayment}
                    disabled={isRetrying || (inventoryCheck !== undefined && !inventoryCheck?.available)}
                  >
                    <RefreshCwIcon className={`size-4 mr-2 ${isRetrying ? 'animate-spin' : ''}`} />
                    {isRetrying ? 'Processing...' : 'Retry Payment'}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="grid lg:grid-cols-3 gap-6">
          {/* Main Content */}
          <div className="lg:col-span-2 min-w-0 space-y-6">
            {/* A link opened by someone who is not the customer (or a guest's
                link without its key): what was bought, never who or where. */}
            {(order as any).access === "limited" && (
              <div className="rounded-xl border-2 border-sunny bg-sunny/20 p-4 text-sm">
                <p className="font-semibold">Address and tracking are hidden</p>
                <p className="mt-1 text-muted-foreground">
                  To see them, sign in with the email or phone you ordered with, or open this order from the link in your order email or WhatsApp.
                </p>
                <Link to="/account" className="mt-2 inline-block">
                  <Button size="sm">Sign in</Button>
                </Link>
              </div>
            )}

            <PackedForYou orderNumber={order.orderNumber || (order as any).checkoutRef} />

            {/* Order Items */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <PackageIcon className="size-5" />
                  Order Items
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {(order.items || []).map((item: any, idx: number) => (
                  <div key={idx}>
                    {idx > 0 && <Separator className="my-4" />}
                    <div className="flex gap-4">
                      {item.productImage && (
                        <div className="size-20 bg-muted rounded-lg overflow-hidden shrink-0">
                          <OrderItemImage
                            src={item.productImage}
                            productId={item.productId}
                            alt={item.productTitle}
                            className="w-full h-full object-cover"
                          />
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <h4 className="font-semibold text-sm line-clamp-2 mb-1">
                          {item.productTitle}
                        </h4>
                        {item.phoneModel && (
                          <p className="text-sm text-muted-foreground mb-1">
                            For: {item.phoneModel}
                          </p>
                        )}
                        {(item as any).lensModel && (
                          <p className="text-sm text-muted-foreground mb-1">
                            Lens: <span className="font-medium text-foreground">{(item as any).lensModel}</span>
                          </p>
                        )}
                        {coverageLabel(item) && (
                          <p className="text-sm text-muted-foreground mb-1">
                            Coverage: <span className="font-medium text-foreground">{coverageLabel(item)}</span>
                          </p>
                        )}
                        {customerVariant(item) && (
                          <p className="text-sm text-muted-foreground mb-2">
                            Variant: {customerVariant(item)}
                          </p>
                        )}
                        <div className="flex items-center gap-4 text-sm">
                          <span className="text-muted-foreground">
                            Qty: {item.quantity}
                          </span>
                          <span className="font-semibold text-primary">
                            ₹{(item.price ?? 0).toFixed(0)} each
                          </span>
                        </div>
                      </div>
                      <div className="text-right">
                        <p className="text-lg font-bold text-primary">
                          ₹{((item.price ?? 0) * (item.quantity ?? 1)).toFixed(0)}
                        </p>
                      </div>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>

            {/* The packing video and the rules for receiving the parcel (full view only). */}
            <PackingVideo order={order} />

            {/* Tracking Information */}
            {(order.awbNumber || order.trackingUrl || order.manualTrackingNumber) && (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <TruckIcon className="size-5" />
                    Tracking Information
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-4">
                    {/* RapidShyp Tracking */}
                    {(order.awbNumber || order.trackingUrl) && (
                      <div className="space-y-3">
                        {order.awbNumber && (
                          <div>
                            <p className="text-xs font-medium text-muted-foreground uppercase mb-1">
                              Tracking Number
                            </p>
                            <p className="text-sm font-mono font-semibold">{order.awbNumber}</p>
                          </div>
                        )}
                        {order.courierName && (
                          <div>
                            <p className="text-xs font-medium text-muted-foreground uppercase mb-1">
                              Courier Partner
                            </p>
                            <p className="text-sm font-semibold">{order.courierName}</p>
                          </div>
                        )}
                        {order.shippingStatus && (
                          <div>
                            <p className="text-xs font-medium text-muted-foreground uppercase mb-1">
                              Status
                            </p>
                            <p className="text-sm">{order.shippingStatus}</p>
                          </div>
                        )}
                        <OrderTrackingHistory
                          placedAt={Number((order as any).createdAt || (order as any)._creationTime) || undefined}
                          scans={(order as any).trackScans}
                          expectedDeliveryAt={(order as any).expectedDeliveryAt}
                          delivered={order.status === "delivered"}
                        />
                        {/* With the courier's scans on this page the journey is already here,
                            so the courier's own site is a quiet link, not the main button. */}
                        {courierTrackUrl(order) && (hasScans(order) ? (
                          <a href={courierTrackUrl(order)!} target="_blank" rel="noopener noreferrer"
                            className="inline-block text-xs font-medium text-muted-foreground underline underline-offset-2 hover:text-foreground">
                            View on the courier's site →
                          </a>
                        ) : (
                          <a
                            href={courierTrackUrl(order)!}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="block"
                          >
                            <Button className="w-full" size="sm">
                              <TruckIcon className="size-4 mr-2" />
                              Track Your Shipment
                            </Button>
                          </a>
                        ))}
                      </div>
                    )}

                    {/* Manual Tracking */}
                    {order.manualTrackingNumber && (
                      <div className={`space-y-3 ${order.awbNumber ? "pt-4 border-t" : ""}`}>
                        {order.awbNumber && (
                          <p className="text-xs font-medium text-muted-foreground uppercase mb-2">
                            Additional Tracking
                          </p>
                        )}
                        <div>
                          <p className="text-xs font-medium text-muted-foreground uppercase mb-1">
                            Tracking Number
                          </p>
                          <p className="text-sm font-mono font-semibold">{order.manualTrackingNumber}</p>
                        </div>
                        {order.manualCourierCompany && (
                          <div>
                            <p className="text-xs font-medium text-muted-foreground uppercase mb-1">
                              Courier Company
                            </p>
                            <p className="text-sm font-semibold">{order.manualCourierCompany}</p>
                          </div>
                        )}
                        {manualTrackUrl(order) && (
                          <a href={manualTrackUrl(order)!} target="_blank" rel="noopener noreferrer" className="block">
                            <Button className="w-full" size="sm">
                              <TruckIcon className="size-4 mr-2" />
                              Track Your Shipment
                            </Button>
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Shipping Address — only in the full view (orderView.ts). */}
            {order.shippingAddress && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <MapPinIcon className="size-5" />
                  Shipping Address
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-1 text-sm">
                  <p className="font-semibold">{order.shippingAddress?.fullName}</p>
                  <p className="text-muted-foreground">{order.shippingAddress?.phone}</p>
                  <p className="text-muted-foreground">
                    {order.shippingAddress?.addressLine1}
                  </p>
                  {order.shippingAddress?.addressLine2 && (
                    <p className="text-muted-foreground">
                      {order.shippingAddress.addressLine2}
                    </p>
                  )}
                  <p className="text-muted-foreground">
                    {order.shippingAddress?.city}{order.shippingAddress?.state ? `, ${order.shippingAddress.state}` : ""}{order.shippingAddress?.pincode ? ` - ${order.shippingAddress.pincode}` : ""}
                  </p>
                </div>
              </CardContent>
            </Card>
            )}

            {/* A way to ask, with the order number already written. */}
            <a
              href={`https://wa.me/919761011121?text=${encodeURIComponent(`Hi, I need help with my order ${order.orderNumber || ""}`.trim())}`}
              target="_blank" rel="noopener noreferrer"
              className="flex items-center justify-between gap-3 rounded-2xl border-2 border-ink/10 bg-card p-4 hover:border-brand"
            >
              <div>
                <p className="text-sm font-semibold">Need help with this order?</p>
                <p className="text-xs text-muted-foreground">Chat with us on WhatsApp — we usually reply within a few hours.</p>
              </div>
              <span className="shrink-0 rounded-lg bg-[#25D366] px-3 py-1.5 text-xs font-bold text-white">WhatsApp</span>
            </a>

            {/* Payment Method */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <CreditCardIcon className="size-5" />
                  Payment Summary
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div>
                  <p className="text-xs text-muted-foreground uppercase mb-1">Payment Method</p>
                  <div className="flex items-center gap-2">
                    {order.paymentMethod === "cod" ? (
                      <>
                        <Badge variant="secondary" className="bg-amber-500/10 text-amber-700 border-amber-500/20">
                          COD
                        </Badge>
                        <span className="text-sm">Cash on Delivery</span>
                      </>
                    ) : (
                      <>
                        <Badge variant="secondary" className={order.paymentStatus === "success" || order.paymentStatus === "refunded"
                          ? "bg-emerald-500/10 text-emerald-700 border-emerald-500/20"
                          : "bg-amber-500/10 text-amber-700 border-amber-500/20"}>
                          {order.paymentStatus === "success" ? "Paid" : order.paymentStatus === "refunded" ? "Refunded" : "Payment pending"}
                        </Badge>
                        <span className="text-sm">
                          Online{/phonepe/i.test(String(order.paymentMethod || "")) ? " (PhonePe)" : ""}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                {order.paymentMethod === "cod" && (
                  <div className="pt-2 border-t space-y-2">
                    {order.prepaidAmount && order.prepaidAmount > 0 ? (
                      <>
                        <div>
                          <p className="text-xs text-muted-foreground uppercase mb-1">Prepaid (PhonePe)</p>
                          <p className="text-sm font-semibold text-blue-600">₹{(order.prepaidAmount ?? 0).toFixed(0)}</p>
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground uppercase mb-1">Balance on Delivery</p>
                          <p className="text-sm font-semibold text-amber-600">₹{(order.codAmount ?? 0).toFixed(0)}</p>
                        </div>
                        <div className="bg-blue-500/10 p-3 rounded-lg text-sm">
                          <p className="text-blue-900 dark:text-blue-100">
                            You paid ₹{(order.prepaidAmount ?? 0).toFixed(0)} upfront. Pay ₹{(order.codAmount ?? 0).toFixed(0)} when the order is delivered.
                          </p>
                        </div>
                      </>
                    ) : (
                      <div className="bg-amber-500/10 p-3 rounded-lg text-sm">
                        <p className="text-amber-900 dark:text-amber-100">
                          Pay ₹{(order.total ?? 0).toFixed(0)} cash when your order is delivered.
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          {/* Sidebar */}
          <div className="lg:col-span-1">
            <Card className="sticky top-24">
              <CardHeader>
                <CardTitle>Order Summary</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-2">
                  <div className="flex justify-between text-sm">
                    <span>Subtotal</span>
                    <span>₹{(order.subtotal ?? 0).toFixed(0)}</span>
                  </div>
                  <div className="flex justify-between items-center text-sm">
                    <span className="flex items-center gap-1">
                      <TruckIcon className="size-3" />
                      Shipping
                    </span>
                    <span>
                      {(order.shippingFee ?? 0) === 0 ? (
                        <span className="text-green-600 font-medium">FREE</span>
                      ) : (
                        `₹${(order.shippingFee ?? 0).toFixed(0)}`
                      )}
                    </span>
                  </div>
                  {order.codFee !== undefined && order.codFee > 0 && (
                    <div className="flex justify-between text-sm">
                      <span>COD Fee</span>
                      <span>₹{(order.codFee ?? 0).toFixed(0)}</span>
                    </div>
                  )}
                  {/* What came off, so the lines add up to the total. */}
                  {Number((order as any).couponDiscount ?? (order as any).discountAmount) > 0 && (
                    <div className="flex justify-between text-sm">
                      <span>
                        Coupon{(order as any).couponCode ? <span className="ml-1 font-mono text-xs">({(order as any).couponCode})</span> : null}
                      </span>
                      <span className="text-green-600">−₹{Number((order as any).couponDiscount ?? (order as any).discountAmount).toFixed(0)}</span>
                    </div>
                  )}
                  {Number((order as any).referralDiscount) > 0 && (
                    <div className="flex justify-between text-sm">
                      <span>Referral discount</span>
                      <span className="text-green-600">−₹{Number((order as any).referralDiscount).toFixed(0)}</span>
                    </div>
                  )}
                  {Number((order as any).walletUsed) > 0 && (
                    <div className="flex justify-between text-sm">
                      <span>Wallet</span>
                      <span className="text-green-600">−₹{Number((order as any).walletUsed).toFixed(0)}</span>
                    </div>
                  )}
                </div>

                <Separator />

                <div className="flex justify-between items-center">
                  <span className="font-semibold">Total</span>
                  <span className="text-2xl font-bold text-primary">
                    ₹{(order.total ?? 0).toFixed(0)}
                  </span>
                </div>

                {/* GST Breakdown */}
                {order.totalGstAmount !== undefined && order.taxableAmount !== undefined && (
                  <>
                    <Separator />
                    <div className="space-y-2 bg-muted/50 p-3 rounded-lg">
                      <p className="text-xs font-medium text-muted-foreground">
                        GST Breakdown (Tax Included)
                      </p>
                      <div className="flex justify-between text-xs">
                        <span>Taxable Amount</span>
                        <span>₹{(order.taxableAmount ?? 0).toFixed(2)}</span>
                      </div>
                      {/* CGST/SGST only when charged; an out-of-state order carries them as 0 beside its IGST. */}
                      {Number(order.cgstAmount) > 0 || Number(order.sgstAmount) > 0 ? (
                        <>
                          <div className="flex justify-between text-xs">
                            <span>CGST (9%)</span>
                            <span>₹{(order.cgstAmount ?? 0).toFixed(2)}</span>
                          </div>
                          <div className="flex justify-between text-xs">
                            <span>SGST (9%)</span>
                            <span>₹{(order.sgstAmount ?? 0).toFixed(2)}</span>
                          </div>
                        </>
                      ) : Number(order.igstAmount) > 0 ? (
                        <div className="flex justify-between text-xs">
                          <span>IGST (18%)</span>
                          <span>₹{(order.igstAmount ?? 0).toFixed(2)}</span>
                        </div>
                      ) : null}
                      <div className="flex justify-between text-xs font-medium pt-1 border-t">
                        <span>Total GST</span>
                        <span>₹{(order.totalGstAmount ?? 0).toFixed(2)}</span>
                      </div>
                    </div>
                  </>
                )}

                <Separator />

                {/* Retry Payment Section */}
                {canPay && (
                  <>
                    {inventoryCheck && !inventoryCheck.available && inventoryCheck.unavailableItems && (
                      <div className="p-3 bg-red-500/10 border border-red-500/20 rounded-lg">
                        <div className="flex items-start gap-2">
                          <AlertTriangleIcon className="size-4 text-red-600 mt-0.5 shrink-0" />
                          <div className="text-sm">
                            <p className="font-medium text-red-900 dark:text-red-100 mb-1">
                              Items Out of Stock
                            </p>
                            <p className="text-xs text-red-700 dark:text-red-300">
                              {inventoryCheck.unavailableItems.map((item) => (
                                <span key={item.variant} className="block">
                                  {item.productTitle}: Need {item.requested}, only {item.available} available
                                </span>
                              ))}
                            </p>
                          </div>
                        </div>
                      </div>
                    )}
                    
                    {/* Desktop/Tablet: Show retry button in sidebar */}
                    <Button
                      className="w-full hidden md:block"
                      onClick={handleRetryPayment}
                      disabled={isRetrying || (inventoryCheck !== undefined && !inventoryCheck?.available)}
                    >
                      <RefreshCwIcon className={`size-4 mr-2 ${isRetrying ? 'animate-spin' : ''}`} />
                      {isRetrying ? 'Processing...' : 'Retry Payment'}
                    </Button>

                    <Separator />
                  </>
                )}

                <div className="space-y-2">
                  <Link to="/orders" className="block">
                    <Button variant="outline" className="w-full">
                      View All Orders
                    </Button>
                  </Link>
                  <Link to="/products" className="block">
                    <Button className="w-full">Continue Shopping</Button>
                  </Link>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function OrderDetailPage() {
  // Allow both authenticated and guest users to view orders
  // Auth checks are handled by the getOrderPublic query
  return <OrderDetailPageInner />;
}
