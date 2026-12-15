import { Link, useLocation } from "react-router-dom";
import { Button } from "./ui/button.tsx";
import { cn } from "@/lib/utils.ts";
import {
  Package,
  Layers,
  FileCode,
  ShoppingCart,
  Users,
  Ticket,
  Star,
  ShoppingBag,
  Bell,
  CreditCard,
  Wallet,
  Mail,
  MessageCircle,
  Database,
  Settings,
  Image,
  ImageOff,
  Truck,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Home,
  Bug,
  Coins,
  BookUser,
  Gift,
  TrendingUp,
  FileText,
  Layout,
  Sparkles,
  Tags, Tag, WandSparkles, LayoutDashboard, FolderDown, ScanLine,
} from "lucide-react";
import { useSidebar } from "./admin-sidebar-context.tsx";
import { useState, useEffect } from "react";
import { BrandLogo } from "./brand-logo.tsx";

interface NavItem {
  path: string;
  label: string;
  icon: typeof Package;
}

interface NavCategory {
  id: string;
  label: string;
  icon: typeof Package;
  items: NavItem[];
}

export function AdminSidebar() {
  const location = useLocation();
  const { collapsed: collapsedSetting, setCollapsed, mobileOpen, setMobileOpen } = useSidebar();
  // The drawer on a phone always opens full width; the icon rail is a desktop thing.
  const collapsed = collapsedSetting && !mobileOpen;
  // Following a link closes the drawer, or it would sit over the page it opened.
  useEffect(() => { setMobileOpen(false); }, [location.pathname]); // eslint-disable-line react-hooks/exhaustive-deps

  // Load expanded state from localStorage
  const [expandedCategories, setExpandedCategories] = useState<Set<string>>(() => {
    const stored = localStorage.getItem("admin-sidebar-expanded");
    if (stored) {
      try {
        return new Set(JSON.parse(stored));
      } catch {
        return new Set(["products", "orders", "marketing", "seo", "communications", "settings"]);
      }
    }
    return new Set(["products", "orders", "marketing", "seo", "communications", "settings"]);
  });

  // Save expanded state to localStorage
  useEffect(() => {
    localStorage.setItem("admin-sidebar-expanded", JSON.stringify([...expandedCategories]));
  }, [expandedCategories]);

  const toggleCategory = (categoryId: string) => {
    setExpandedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(categoryId)) {
        next.delete(categoryId);
      } else {
        next.add(categoryId);
      }
      return next;
    });
  };

  const isActive = (path: string) => {
    return location.pathname === path || location.pathname.startsWith(path + "/");
  };

  const categories: NavCategory[] = [
    {
      id: "products",
      label: "Products & Inventory",
      icon: Package,
      items: [
        { path: "/backend-skinly/products", label: "Products", icon: Package },
        { path: "/backend-skinly/product-categories", label: "Categories", icon: Tags },
        { path: "/backend-skinly/product-sections", label: "Page Sections", icon: Layout },
        { path: "/backend-skinly/product-classification", label: "Classification", icon: Layers },
        { path: "/backend-skinly/collections", label: "Collections", icon: Layers },
        { path: "/backend-skinly/variant-presets", label: "Variant Presets", icon: Layers },
        { path: "/backend-skinly/models", label: "Models", icon: Database },
        { path: "/backend-skinly/mockups-advanced", label: "Advanced Mockups", icon: Image },
        { path: "/backend-skinly/media", label: "Media Library", icon: Image },
        { path: "/backend-skinly/broken-images", label: "Broken Images", icon: ImageOff },
        { path: "/backend-skinly/ai-mockups", label: "AI Mockup Studio", icon: WandSparkles },
        { path: "/backend-skinly/launch", label: "Quick Launch", icon: Sparkles },
      ],
    },
    {
      id: "orders",
      label: "Orders & Sales",
      icon: ShoppingCart,
      items: [
        { path: "/backend-skinly/orders", label: "Orders", icon: ShoppingCart },
        { path: "/backend-skinly/resources", label: "Resources", icon: FolderDown },
        { path: "/backend-skinly/customers", label: "Customers", icon: Users },
        { path: "/backend-skinly/abandoned-carts", label: "Abandoned Carts", icon: ShoppingBag },
        { path: "/backend-skinly/stock-notifications", label: "Stock Alerts", icon: Bell },
        { path: "/backend-skinly/clearance", label: "Clearance Sale", icon: Tag },
        { path: "/backend-skinly/meesho", label: "Meesho", icon: ScanLine },
      ],
    },
    {
      id: "marketing",
      label: "Marketing & Promotions",
      icon: TrendingUp,
      items: [
        { path: "/backend-skinly/contacts", label: "WhatsApp Contacts", icon: BookUser },
        { path: "/backend-skinly/coupons", label: "Coupons", icon: Ticket },
        { path: "/backend-skinly/reviews", label: "Reviews", icon: Star },
        { path: "/backend-skinly/upsells", label: "Upsells", icon: TrendingUp },
        { path: "/backend-skinly/cashback", label: "Cashback", icon: Coins },
        { path: "/backend-skinly/wallet", label: "Wallet", icon: Wallet },
        { path: "/backend-skinly/referrals", label: "Referrals", icon: Gift },
      ],
    },
    {
      id: "seo",
      label: "SEO & Content",
      icon: FileText,
      items: [
        { path: "/backend-skinly/homepage", label: "Homepage", icon: Home },
        { path: "/backend-skinly/seo-templates", label: "SEO Templates", icon: Layout },
        { path: "/backend-skinly/seo-pages", label: "SEO Pages", icon: FileText },
        { path: "/backend-skinly/seo-automation", label: "SEO Automation", icon: Sparkles },
        { path: "/backend-skinly/seo-generator", label: "SEO Generator", icon: Sparkles },
      ],
    },
    {
      id: "communications",
      label: "Communications",
      icon: MessageCircle,
      items: [
        { path: "/backend-skinly/whatsapp", label: "WhatsApp", icon: MessageCircle },
        { path: "/backend-skinly/whatsapp/messages", label: "WA Messages", icon: MessageCircle },
        { path: "/backend-skinly/whatsapp/health", label: "WA Health", icon: MessageCircle },
        { path: "/backend-skinly/whatsapp/debug-logs", label: "WA Debug Logs", icon: MessageCircle },
        { path: "/backend-skinly/emails", label: "Email Templates", icon: Mail },
      ],
    },
    {
      id: "settings",
      label: "Settings & Configuration",
      icon: Settings,
      items: [
        { path: "/backend-skinly/cod", label: "COD Settings", icon: CreditCard },
        { path: "/backend-skinly/shipping", label: "Shipping Settings", icon: Truck },
        { path: "/backend-skinly/settings", label: "Settings", icon: Settings },
        { path: "/backend-skinly/oos", label: "Listing order", icon: Settings },
        { path: "/backend-skinly/bugs", label: "Bug Reports", icon: Bug },
      ],
    },
  ];

  return (
    <aside
      className={cn(
        "fixed left-0 top-0 h-screen bg-card border-r flex flex-col transition-all duration-300 z-50",
        collapsed ? "w-16" : "w-64",
        mobileOpen ? "translate-x-0 shadow-2xl" : "-translate-x-full md:translate-x-0"
      )}
    >
      {/* Logo & Toggle */}
      <div className="p-4 border-b flex items-center justify-between">
        {!collapsed && (
          <BrandLogo type="header" imgClassName="h-8" />
        )}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => (mobileOpen ? setMobileOpen(false) : setCollapsed(!collapsedSetting))}
          className={cn("shrink-0", collapsed && "mx-auto")}
        >
          {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
        </Button>
      </div>

      {/* Home sits above the groups: it is where the day starts, not a page among forty. */}
      <div className="px-2 pt-2">
        <Link
          to="/backend-skinly"
          title="Dashboard"
          className={cn(
            "flex items-center gap-3 rounded-md px-3 py-2 text-sm font-semibold transition-colors",
            collapsed && "justify-center",
            location.pathname === "/backend-skinly" || location.pathname === "/backend-skinly/"
              ? "bg-primary text-primary-foreground"
              : "text-foreground hover:bg-accent hover:text-accent-foreground"
          )}
        >
          <LayoutDashboard className={cn("shrink-0", collapsed ? "h-5 w-5" : "h-4 w-4")} />
          {!collapsed && <span>Dashboard</span>}
        </Link>
      </div>

      {/* Navigation */}
      <nav className="flex-1 overflow-y-auto p-2">
        {collapsed ? (
          // Show flat list of icons when collapsed
          <div className="space-y-1">
            {categories.flatMap((category) =>
              category.items.map((item) => {
                const Icon = item.icon;
                const active = isActive(item.path);
                return (
                  <Link
                    key={item.path}
                    to={item.path}
                    className={cn(
                      "flex items-center justify-center px-3 py-2 rounded-md text-sm font-medium transition-colors",
                      active
                        ? "bg-primary text-primary-foreground"
                        : "text-foreground hover:bg-accent hover:text-accent-foreground"
                    )}
                    title={item.label}
                  >
                    <Icon className="h-5 w-5 shrink-0" />
                  </Link>
                );
              })
            )}
          </div>
        ) : (
          // Show grouped categories when expanded
          <div className="space-y-2">
            {categories.map((category) => {
              const CategoryIcon = category.icon;
              const isExpanded = expandedCategories.has(category.id);
              const hasActiveItem = category.items.some((item) => isActive(item.path));

              return (
                <div key={category.id}>
                  {/* Category Header */}
                  <button
                    onClick={() => toggleCategory(category.id)}
                    className={cn(
                      "w-full flex items-center gap-2 px-3 py-2 rounded-md text-sm font-semibold transition-colors",
                      hasActiveItem
                        ? "text-primary"
                        : "text-muted-foreground hover:text-foreground hover:bg-accent"
                    )}
                  >
                    <CategoryIcon className="h-4 w-4 shrink-0" />
                    <span className="flex-1 text-left">{category.label}</span>
                    {isExpanded ? (
                      <ChevronUp className="h-4 w-4 shrink-0" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0" />
                    )}
                  </button>

                  {/* Category Items */}
                  {isExpanded && (
                    <div className="ml-2 mt-1 space-y-1">
                      {category.items.map((item) => {
                        const Icon = item.icon;
                        const active = isActive(item.path);
                        return (
                          <Link
                            key={item.path}
                            to={item.path}
                            className={cn(
                              "flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium transition-colors",
                              active
                                ? "bg-primary text-primary-foreground"
                                : "text-foreground hover:bg-accent hover:text-accent-foreground"
                            )}
                          >
                            <Icon className="h-4 w-4 shrink-0" />
                            <span>{item.label}</span>
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </nav>

      {/* View Store Button */}
      <div className="p-4 border-t">
        <Link to="/">
          <Button
            variant="outline"
            size="sm"
            className={cn("w-full", collapsed && "px-2")}
          >
            <Home className="h-4 w-4" />
            {!collapsed && <span className="ml-2">View Store</span>}
          </Button>
        </Link>
      </div>
    </aside>
  );
}
