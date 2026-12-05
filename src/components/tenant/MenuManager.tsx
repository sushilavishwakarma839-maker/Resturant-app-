import { ArrowDown, ArrowUp, Edit2, ImagePlus, Loader2, Plus, Search, Trash2, Upload, Utensils, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react';
import { apiFetch } from '../../lib/api';
import { formatMoney } from '../../lib/exporters';
import { scaleDishImage, type ImageFitMode } from '../../lib/imageScaler';
import type { DietaryType, MenuCategory, MenuItem } from '../../types/saas';
import { ConfirmDialog, ModalShell } from '../ui/DialogShell';

const PRESET_DISH_IMAGES = [
  { label: 'Tandoori Paneer Tikka', url: '/src/assets/images/dish_paneer_tikka_1796440850411.jpg' },
  { label: 'Wood-Fired Pizza', url: '/src/assets/images/dish_woodfired_pizza_1796440850997.jpg' },
  { label: 'Truffle Mushroom Pasta', url: '/src/assets/images/dish_truffle_pasta_1796440850885.jpg' },
  { label: 'Tiramisu & Cold Brew', url: '/src/assets/images/dish_tiramisu_coffee_1796440850671.jpg' },
];

interface MenuManagerProps {
  currency: string;
  canEdit: boolean;
  onNotify: (msg: string) => void;
}

function extractHalfFullPrices(item: MenuItem): { halfPrice: number; fullPrice: number } | null {
  const half = item.variants.find((v) => v.name.trim().toLowerCase() === 'half');
  const full = item.variants.find((v) => v.name.trim().toLowerCase() === 'full');
  if (!half || !full) return null;
  return {
    halfPrice: Math.max(0, Math.round((item.price + half.priceDelta) * 100) / 100),
    fullPrice: Math.max(0, Math.round((item.price + full.priceDelta) * 100) / 100),
  };
}

export function MenuManager({ currency, canEdit, onNotify }: MenuManagerProps) {
  const [categories, setCategories] = useState<MenuCategory[]>([]);
  const [items, setItems] = useState<MenuItem[]>([]);
  const [selectedCat, setSelectedCat] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  // Delete confirmation state
  const [confirmDelete, setConfirmDelete] = useState<
    | { type: 'category'; id: string; name: string }
    | { type: 'item'; id: string; name: string }
    | null
  >(null);
  const [deleting, setDeleting] = useState(false);

  // Category modal
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [catName, setCatName] = useState('');
  const [catDesc, setCatDesc] = useState('');
  const [catFrom, setCatFrom] = useState('10:00');
  const [catTo, setCatTo] = useState('23:00');
  const [savingCat, setSavingCat] = useState(false);

  // Item modal
  const [itemModalOpen, setItemModalOpen] = useState(false);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [itemCategoryId, setItemCategoryId] = useState('');
  const [itemName, setItemName] = useState('');
  const [itemDesc, setItemDesc] = useState('');
  const [pricingMode, setPricingMode] = useState<'single' | 'half_full'>('single');
  const [itemPrice, setItemPrice] = useState('');
  const [halfPrice, setHalfPrice] = useState('');
  const [fullPrice, setFullPrice] = useState('');
  const [itemDietary, setItemDietary] = useState<DietaryType>('veg');
  const [itemPrep, setItemPrep] = useState('15');
  const [itemImage, setItemImage] = useState('');
  const [itemCustom, setItemCustom] = useState('');
  const [variantsDraft, setVariantsDraft] = useState<Array<{ name: string; priceDelta: string }>>([
    { name: 'Regular', priceDelta: '0' },
  ]);
  const [addonsDraft, setAddonsDraft] = useState<Array<{ name: string; price: string }>>([]);
  const [savingItem, setSavingItem] = useState(false);

  // Dish photo auto-scaling & upload state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [rawImageFile, setRawImageFile] = useState<File | null>(null);
  const [imageFitMode, setImageFitMode] = useState<ImageFitMode>('cover');
  const [uploadingImage, setUploadingImage] = useState(false);
  const [imageMeta, setImageMeta] = useState<{ width: number; height: number; sizeKb: number } | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [previewBroken, setPreviewBroken] = useState(false);

  const loadMenu = useCallback(async () => {
    try {
      const res = await apiFetch<{ categories: MenuCategory[]; items: MenuItem[] }>('/api/tenant/menu');
      setCategories(res.categories);
      setItems(res.items);
      if (!itemCategoryId && res.categories[0]) setItemCategoryId(res.categories[0].id);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load menu.');
    } finally {
      setLoading(false);
    }
  }, [itemCategoryId, onNotify]);

  useEffect(() => {
    void loadMenu();
  }, [loadMenu]);

  const handleCreateCategory = async (e: FormEvent) => {
    e.preventDefault();
    if (savingCat) return;
    setSavingCat(true);
    try {
      await apiFetch('/api/tenant/categories', {
        method: 'POST',
        body: { name: catName.trim(), description: catDesc.trim(), availableFrom: catFrom, availableTo: catTo },
      });
      setCatModalOpen(false);
      setCatName('');
      setCatDesc('');
      onNotify('Category added. Live table menus updated.');
      await loadMenu();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create category.');
    } finally {
      setSavingCat(false);
    }
  };

  const handleToggleCategory = async (cat: MenuCategory) => {
    setBusyId(cat.id);
    try {
      await apiFetch(`/api/tenant/categories/${cat.id}`, {
        method: 'PATCH',
        body: { isActive: !cat.isActive },
      });
      await loadMenu();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update category.');
    } finally {
      setBusyId(null);
    }
  };

  const handleReorderCategory = async (cat: MenuCategory, dir: -1 | 1) => {
    const idx = categories.findIndex((c) => c.id === cat.id);
    const swap = categories[idx + dir];
    if (!swap) return;
    setBusyId(cat.id);
    try {
      await Promise.all([
        apiFetch(`/api/tenant/categories/${cat.id}`, {
          method: 'PATCH',
          body: { sortOrder: swap.sortOrder },
        }),
        apiFetch(`/api/tenant/categories/${swap.id}`, {
          method: 'PATCH',
          body: { sortOrder: cat.sortOrder },
        }),
      ]);
      await loadMenu();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Reorder failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDelete || deleting) return;
    setDeleting(true);
    try {
      if (confirmDelete.type === 'category') {
        await apiFetch(`/api/tenant/categories/${confirmDelete.id}`, { method: 'DELETE' });
        if (selectedCat === confirmDelete.id) setSelectedCat('all');
        onNotify(`Category "${confirmDelete.name}" deleted.`);
      } else {
        await apiFetch(`/api/tenant/items/${confirmDelete.id}`, { method: 'DELETE' });
        onNotify(`Dish "${confirmDelete.name}" deleted.`);
      }
      setConfirmDelete(null);
      await loadMenu();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setDeleting(false);
    }
  };

  const processAndUploadDishPhoto = async (file: File, fit: ImageFitMode) => {
    setUploadingImage(true);
    setPreviewBroken(false);
    try {
      const scaled = await scaleDishImage(file, { targetSize: 800, fit });
      const res = await apiFetch<{ imageUrl: string }>('/api/tenant/uploads/dish-image', {
        method: 'POST',
        body: { dataUrl: scaled.dataUrl },
      });
      setRawImageFile(file);
      setItemImage(res.imageUrl);
      setImageMeta({ width: scaled.width, height: scaled.height, sizeKb: scaled.sizeKb });
      onNotify(`Photo auto-scaled (${scaled.width}×${scaled.height}) and ready to save.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to upload dish photo.');
    } finally {
      setUploadingImage(false);
    }
  };

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void processAndUploadDishPhoto(file, imageFitMode);
  };

  const handleDropPhoto = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void processAndUploadDishPhoto(file, imageFitMode);
  };

  const handleFitModeChange = (nextFit: ImageFitMode) => {
    setImageFitMode(nextFit);
    if (rawImageFile && !uploadingImage) {
      void processAndUploadDishPhoto(rawImageFile, nextFit);
    }
  };

  const openNewItemModal = () => {
    setEditingItemId(null);
    setItemCategoryId(categories[0]?.id || '');
    setItemName('');
    setItemDesc('');
    setPricingMode('single');
    setItemPrice('');
    setHalfPrice('');
    setFullPrice('');
    setItemDietary('veg');
    setItemPrep('15');
    setItemImage('');
    setRawImageFile(null);
    setImageFitMode('cover');
    setImageMeta(null);
    setPreviewBroken(false);
    setItemCustom('');
    setVariantsDraft([{ name: 'Regular', priceDelta: '0' }]);
    setAddonsDraft([]);
    setItemModalOpen(true);
  };

  const openEditItemModal = (item: MenuItem) => {
    const hf = extractHalfFullPrices(item);
    setEditingItemId(item.id);
    setItemCategoryId(item.categoryId);
    setItemName(item.name);
    setItemDesc(item.description);
    if (hf) {
      setPricingMode('half_full');
      setHalfPrice(String(hf.halfPrice));
      setFullPrice(String(hf.fullPrice));
      setItemPrice(String(hf.halfPrice));
    } else {
      setPricingMode('single');
      setItemPrice(String(item.price));
      setHalfPrice('');
      setFullPrice('');
    }
    setItemDietary(item.dietaryType);
    setItemPrep(String(item.prepTimeMins));
    setItemImage(item.imageUrl || '');
    setRawImageFile(null);
    setImageFitMode('cover');
    setImageMeta(null);
    setPreviewBroken(false);
    setItemCustom(item.customizationOptions || '');
    setVariantsDraft(
      item.variants.length > 0
        ? item.variants.map((v) => ({ name: v.name, priceDelta: String(v.priceDelta) }))
        : [{ name: 'Regular', priceDelta: '0' }],
    );
    setAddonsDraft(item.addons.map((a) => ({ name: a.name, price: String(a.price) })));
    setItemModalOpen(true);
  };

  const handleSaveItem = async (e: FormEvent) => {
    e.preventDefault();
    if (savingItem || uploadingImage) return;

    let basePriceNum = 0;
    let finalVariants: Array<{ name: string; priceDelta: number; isDefault: boolean }> = [];

    if (pricingMode === 'half_full') {
      const halfNum = Number(halfPrice);
      const fullNum = Number(fullPrice);
      if (Number.isNaN(halfNum) || halfNum < 0 || Number.isNaN(fullNum) || fullNum < 0) {
        onNotify('Enter valid Half and Full prices.');
        return;
      }
      basePriceNum = Math.round(halfNum * 100) / 100;
      const fullDelta = Math.round((fullNum - halfNum) * 100) / 100;
      finalVariants = [
        { name: 'Half', priceDelta: 0, isDefault: true },
        { name: 'Full', priceDelta: fullDelta, isDefault: false },
      ];
    } else {
      const priceNum = Number(itemPrice);
      if (Number.isNaN(priceNum) || priceNum < 0) {
        onNotify('Enter a valid non-negative price.');
        return;
      }
      basePriceNum = Math.round(priceNum * 100) / 100;
      finalVariants = variantsDraft
        .filter((v) => v.name.trim())
        .map((v, idx) => ({
          name: v.name.trim(),
          priceDelta: Number(v.priceDelta) || 0,
          isDefault: idx === 0,
        }));
    }

    setSavingItem(true);
    const payload = {
      categoryId: itemCategoryId,
      name: itemName.trim(),
      description: itemDesc.trim(),
      imageUrl: itemImage.trim(),
      price: basePriceNum,
      dietaryType: itemDietary,
      isAvailable: true,
      prepTimeMins: Math.max(1, Number(itemPrep) || 15),
      customizationOptions: itemCustom.trim(),
      variants: finalVariants,
      addons: addonsDraft
        .filter((a) => a.name.trim())
        .map((a) => ({
          name: a.name.trim(),
          price: Math.max(0, Number(a.price) || 0),
          isAvailable: true,
        })),
    };

    try {
      if (editingItemId) {
        await apiFetch(`/api/tenant/items/${editingItemId}`, { method: 'PATCH', body: payload });
        setFailedImages((prev) => {
          const next = { ...prev };
          delete next[editingItemId];
          return next;
        });
        onNotify('Menu item updated across all live tables.');
      } else {
        await apiFetch('/api/tenant/items', { method: 'POST', body: payload });
        onNotify('Menu item published to all live tables.');
      }
      setItemModalOpen(false);
      await loadMenu();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to save menu item.');
    } finally {
      setSavingItem(false);
    }
  };

  const handleToggleItemAvailability = async (item: MenuItem) => {
    setBusyId(item.id);
    try {
      await apiFetch(`/api/tenant/items/${item.id}`, {
        method: 'PATCH',
        body: { isAvailable: !item.isAvailable },
      });
      await loadMenu();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setBusyId(null);
    }
  };

  const filteredItems = items.filter((item) => {
    const matchCat = selectedCat === 'all' || item.categoryId === selectedCat;
    const q = search.trim().toLowerCase();
    const matchText =
      !q || item.name.toLowerCase().includes(q) || item.description.toLowerCase().includes(q);
    return matchCat && matchText;
  });

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-40 bg-white border border-[#E5E2DC] rounded-xl animate-pulse" />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-32 bg-white border border-[#E5E2DC] rounded-xl animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Categories Section */}
      <section className="bg-white border border-[#E5E2DC] rounded-xl p-4 sm:p-5 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h2 className="text-base font-display font-bold text-stone-900">
              Menu Categories ({categories.length})
            </h2>
            <p className="text-xs sm:text-[13px] text-stone-500 mt-0.5 leading-relaxed">
              Changes sync immediately to every active table menu.
            </p>
          </div>
          {canEdit && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setCatModalOpen(true)}
                className="h-9 px-3.5 text-xs font-semibold border border-stone-300 bg-white text-stone-800 hover:bg-stone-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" strokeWidth={2} />
                Add Category
              </button>
              <button
                type="button"
                disabled={categories.length === 0}
                onClick={openNewItemModal}
                title={categories.length === 0 ? 'Add a category first' : undefined}
                className="h-9 px-3.5 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] disabled:opacity-40 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" strokeWidth={2} />
                Add Dish
              </button>
            </div>
          )}
        </div>

        {categories.length === 0 ? (
          <div className="py-8 text-center text-xs sm:text-sm text-stone-500 border-t border-[#E5E2DC]">
            Create your first menu category to start adding dishes.
          </div>
        ) : (
          <div className="divide-y divide-[#E5E2DC]/70">
            {categories.map((cat, idx) => {
              const busy = busyId === cat.id;
              return (
                <div key={cat.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-[13px]">
                  <div className="min-w-0 flex-1 break-words">
                    <span className="font-semibold text-stone-900">{cat.name}</span>
                    <span className="text-stone-400 mx-2">·</span>
                    <span className="text-stone-500 font-mono tabular-nums">
                      {cat.availableFrom}–{cat.availableTo}
                    </span>
                    <span className="text-stone-400 mx-2">·</span>
                    <span className={cat.isActive ? 'text-[#15803D] font-semibold' : 'text-stone-400'}>
                      {cat.isActive ? 'Visible' : 'Hidden'}
                    </span>
                  </div>
                  {canEdit && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={idx === 0 || busy}
                        onClick={() => void handleReorderCategory(cat, -1)}
                        className="w-8 h-8 inline-flex items-center justify-center text-stone-500 hover:text-stone-900 hover:bg-stone-100 rounded-lg disabled:opacity-30 cursor-pointer"
                        aria-label={`Move ${cat.name} up`}
                      >
                        <ArrowUp className="w-3.5 h-3.5" strokeWidth={1.75} />
                      </button>
                      <button
                        type="button"
                        disabled={idx === categories.length - 1 || busy}
                        onClick={() => void handleReorderCategory(cat, 1)}
                        className="w-8 h-8 inline-flex items-center justify-center text-stone-500 hover:text-stone-900 hover:bg-stone-100 rounded-lg disabled:opacity-30 cursor-pointer"
                        aria-label={`Move ${cat.name} down`}
                      >
                        <ArrowDown className="w-3.5 h-3.5" strokeWidth={1.75} />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleToggleCategory(cat)}
                        className="h-8 px-2.5 border border-stone-300 rounded-lg hover:bg-stone-50 text-stone-700 font-medium disabled:opacity-50 cursor-pointer"
                      >
                        {cat.isActive ? 'Hide' : 'Show'}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmDelete({ type: 'category', id: cat.id, name: cat.name })}
                        className="w-8 h-8 inline-flex items-center justify-center text-red-700 hover:bg-red-50 rounded-lg disabled:opacity-50 cursor-pointer"
                        aria-label={`Delete ${cat.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Dishes Toolbar + Standalone Dish Cards (Zero Cards-Within-Cards) */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-[#EAE7E1] rounded-lg overflow-x-auto">
            <button
              type="button"
              onClick={() => setSelectedCat('all')}
              className={`h-8 px-3 text-xs font-semibold rounded-md whitespace-nowrap shrink-0 cursor-pointer ${
                selectedCat === 'all' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              All ({items.length})
            </button>
            {categories.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelectedCat(c.id)}
                className={`h-8 px-3 text-xs font-semibold rounded-md whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedCat === c.id ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-600 hover:text-stone-900'
                }`}
              >
                {c.name}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-60 shrink-0">
            <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter dishes..."
              aria-label="Filter dishes"
              className="w-full h-9 pl-9 pr-3 text-xs text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
            />
          </div>
        </div>

        {filteredItems.length === 0 ? (
          <div className="bg-white border border-[#E5E2DC] rounded-xl py-12 px-4 text-center space-y-2">
            <p className="text-sm font-semibold text-stone-900">No dishes found</p>
            <p className="text-xs text-stone-500">
              {items.length === 0
                ? 'Add your first dish to publish your digital table menu.'
                : 'Try clearing your search or selecting All categories.'}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filteredItems.map((item) => {
              const cat = categories.find((c) => c.id === item.categoryId);
              const busy = busyId === item.id;
              const hf = extractHalfFullPrices(item);
              return (
                <div
                  key={item.id}
                  className="bg-white border border-[#E5E2DC] rounded-xl p-3.5 sm:p-4 flex gap-3 sm:gap-4 min-w-0"
                >
                  <div className="w-20 h-20 sm:w-24 sm:h-24 aspect-square rounded-lg overflow-hidden bg-stone-100 border border-[#E5E2DC] shrink-0">
                    {item.imageUrl && !failedImages[item.id] ? (
                      <img
                        src={item.imageUrl}
                        alt={item.name}
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        onError={() => setFailedImages((p) => ({ ...p, [item.id]: true }))}
                        className="w-full h-full object-cover object-center"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-stone-400">
                        <Utensils className="w-5 h-5" strokeWidth={1.75} />
                      </div>
                    )}
                  </div>
                  <div className="flex-1 min-w-0 flex flex-col justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                        <div className="min-w-0 flex-1">
                          <p className="text-xs text-stone-500 break-words">
                            <span
                              className={
                                item.dietaryType === 'veg'
                                  ? 'text-[#15803D] font-semibold'
                                  : item.dietaryType === 'egg'
                                    ? 'text-amber-700 font-semibold'
                                    : 'text-red-700 font-semibold'
                              }
                            >
                              {item.dietaryType === 'veg'
                                ? 'Veg'
                                : item.dietaryType === 'egg'
                                  ? 'Egg'
                                  : 'Non-Veg'}
                            </span>
                            {' · '}
                            {cat?.name || 'Menu'}
                            {' · '}
                            <span className="tabular-nums">{item.prepTimeMins}m</span>
                          </p>
                          <h3 className="text-[15px] sm:text-base font-display font-bold text-stone-900 leading-snug break-words mt-0.5">
                            {item.name}
                          </h3>
                        </div>
                        {hf ? (
                          <div className="text-left sm:text-right shrink-0 font-mono tabular-nums text-xs">
                            <p className="font-bold text-stone-900">
                              Half {formatMoney(hf.halfPrice, currency)}
                            </p>
                            <p className="font-semibold text-[#15803D]">
                              Full {formatMoney(hf.fullPrice, currency)}
                            </p>
                          </div>
                        ) : (
                          <span className="text-sm font-mono font-bold tabular-nums text-stone-900 shrink-0">
                            {formatMoney(item.price, currency)}
                          </span>
                        )}
                      </div>
                      {item.description && (
                        <p className="mt-1 text-xs sm:text-[13px] text-stone-600 line-clamp-2 leading-relaxed break-words">
                          {item.description}
                        </p>
                      )}
                      <p className="mt-1 text-xs text-stone-500 tabular-nums">
                        {hf ? 'Half & Full' : `${item.variants.length} sizes`} · {item.addons.length} add-ons
                      </p>
                    </div>

                    {canEdit && (
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleToggleItemAvailability(item)}
                          className={`h-8 px-2.5 text-xs font-semibold rounded-lg border disabled:opacity-50 cursor-pointer ${
                            item.isAvailable
                              ? 'border-green-200 text-[#15803D] bg-green-50/60 hover:bg-green-50'
                              : 'border-stone-300 text-stone-600 bg-stone-50 hover:bg-stone-100'
                          }`}
                        >
                          {item.isAvailable ? 'Available' : 'Sold Out'}
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditItemModal(item)}
                          className="h-8 px-2.5 text-xs font-medium border border-stone-300 bg-white text-stone-700 rounded-lg hover:bg-stone-50 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Edit2 className="w-3 h-3" strokeWidth={1.75} />
                          Edit
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmDelete({ type: 'item', id: item.id, name: item.name })}
                          className="w-8 h-8 inline-flex items-center justify-center text-red-700 hover:bg-red-50 rounded-lg cursor-pointer"
                          aria-label={`Delete ${item.name}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Add Category Modal */}
      <ModalShell
        open={catModalOpen}
        onClose={() => setCatModalOpen(false)}
        title="New Menu Category"
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleCreateCategory} className="p-5 space-y-4">
          <div>
            <label htmlFor="cat-name" className="block text-xs font-medium text-stone-700 mb-1.5">
              Category Name
            </label>
            <input
              id="cat-name"
              required
              value={catName}
              onChange={(e) => setCatName(e.target.value)}
              className="w-full h-10 px-3 text-sm text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
            />
          </div>
          <div>
            <label htmlFor="cat-desc" className="block text-xs font-medium text-stone-700 mb-1.5">
              Description <span className="text-stone-400">(optional)</span>
            </label>
            <input
              id="cat-desc"
              value={catDesc}
              onChange={(e) => setCatDesc(e.target.value)}
              className="w-full h-10 px-3 text-sm text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="cat-from" className="block text-xs font-medium text-stone-700 mb-1.5">
                Available From
              </label>
              <input
                id="cat-from"
                type="time"
                value={catFrom}
                onChange={(e) => setCatFrom(e.target.value)}
                className="w-full h-10 px-3 text-sm text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="cat-to" className="block text-xs font-medium text-stone-700 mb-1.5">
                Available To
              </label>
              <input
                id="cat-to"
                type="time"
                value={catTo}
                onChange={(e) => setCatTo(e.target.value)}
                className="w-full h-10 px-3 text-sm text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-[#E5E2DC]">
            <button
              type="button"
              onClick={() => setCatModalOpen(false)}
              className="h-10 px-4 text-xs font-medium text-stone-700 border border-stone-300 rounded-lg hover:bg-stone-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingCat}
              className="h-10 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              {savingCat && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Create Category
            </button>
          </div>
        </form>
      </ModalShell>

      {/* Add / Edit Item Modal */}
      <ModalShell
        open={itemModalOpen}
        onClose={() => setItemModalOpen(false)}
        title={editingItemId ? 'Edit Dish' : 'Add Dish'}
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleSaveItem} className="p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="dish-cat" className="block text-xs font-medium text-stone-700 mb-1.5">
                Category
              </label>
              <select
                id="dish-cat"
                required
                value={itemCategoryId}
                onChange={(e) => setItemCategoryId(e.target.value)}
                className="w-full h-10 px-3 text-sm text-stone-900 border border-stone-300 rounded-lg bg-white focus:border-[#15803D]"
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="dish-name" className="block text-xs font-medium text-stone-700 mb-1.5">
                Dish Name
              </label>
              <input
                id="dish-name"
                required
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
                className="w-full h-10 px-3 text-sm text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="dish-diet" className="block text-xs font-medium text-stone-700 mb-1.5">
                  Dietary
                </label>
                <select
                  id="dish-diet"
                  value={itemDietary}
                  onChange={(e) => setItemDietary(e.target.value as DietaryType)}
                  className="w-full h-10 px-2.5 text-sm text-stone-900 border border-stone-300 rounded-lg bg-white focus:border-[#15803D]"
                >
                  <option value="veg">Veg</option>
                  <option value="non_veg">Non-Veg</option>
                  <option value="egg">Egg</option>
                </select>
              </div>
              <div>
                <label htmlFor="dish-prep" className="block text-xs font-medium text-stone-700 mb-1.5">
                  Prep (min)
                </label>
                <input
                  id="dish-prep"
                  type="number"
                  min="1"
                  max="180"
                  value={itemPrep}
                  onChange={(e) => setItemPrep(e.target.value)}
                  className="w-full h-10 px-2.5 text-sm font-mono tabular-nums text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
                />
              </div>
            </div>
          </div>

          {/* Pricing Type: Single Price vs Half & Full */}
          <div className="p-3.5 rounded-xl bg-[#F8F7F5] border border-[#E5E2DC] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-stone-900">Portion Pricing</span>
              <div className="inline-flex items-center p-0.5 bg-[#EAE7E1] rounded-lg">
                <button
                  type="button"
                  onClick={() => setPricingMode('single')}
                  className={`h-8 px-3 text-xs font-semibold rounded-md cursor-pointer ${
                    pricingMode === 'single'
                      ? 'bg-white text-stone-900 shadow-xs'
                      : 'text-stone-600 hover:text-stone-900'
                  }`}
                >
                  Single Price
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPricingMode('half_full');
                    if (!halfPrice && itemPrice) setHalfPrice(itemPrice);
                  }}
                  className={`h-8 px-3 text-xs font-semibold rounded-md cursor-pointer ${
                    pricingMode === 'half_full'
                      ? 'bg-[#15803D] text-white shadow-xs'
                      : 'text-stone-600 hover:text-stone-900'
                  }`}
                >
                  Half &amp; Full
                </button>
              </div>
            </div>

            {pricingMode === 'half_full' ? (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="dish-half-price" className="block text-xs font-medium text-stone-700 mb-1.5">
                    Half Price ({currency})
                  </label>
                  <input
                    id="dish-half-price"
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    placeholder="e.g. 180"
                    value={halfPrice}
                    onChange={(e) => setHalfPrice(e.target.value)}
                    className="w-full h-10 px-3 text-sm font-mono tabular-nums text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
                  />
                </div>
                <div>
                  <label htmlFor="dish-full-price" className="block text-xs font-medium text-stone-700 mb-1.5">
                    Full Price ({currency})
                  </label>
                  <input
                    id="dish-full-price"
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    placeholder="e.g. 320"
                    value={fullPrice}
                    onChange={(e) => setFullPrice(e.target.value)}
                    className="w-full h-10 px-3 text-sm font-mono tabular-nums text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
                  />
                </div>
              </div>
            ) : (
              <div>
                <label htmlFor="dish-price" className="block text-xs font-medium text-stone-700 mb-1.5">
                  Price ({currency})
                </label>
                <input
                  id="dish-price"
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={itemPrice}
                  onChange={(e) => setItemPrice(e.target.value)}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
                />
              </div>
            )}
          </div>

          <div>
            <label htmlFor="dish-desc" className="block text-xs font-medium text-stone-700 mb-1.5">
              Description
            </label>
            <textarea
              id="dish-desc"
              rows={2}
              value={itemDesc}
              onChange={(e) => setItemDesc(e.target.value)}
              className="w-full px-3 py-2 text-sm text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
            />
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="dish-img" className="block text-xs font-semibold text-stone-800">
                Dish Photo <span className="font-normal text-stone-500">(auto-scaled to fit menu cards)</span>
              </label>
              {itemImage && (
                <button
                  type="button"
                  disabled={uploadingImage}
                  onClick={() => {
                    setItemImage('');
                    setRawImageFile(null);
                    setImageMeta(null);
                    setPreviewBroken(false);
                  }}
                  className="text-xs font-medium text-stone-500 hover:text-red-700 inline-flex items-center gap-1 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={1.75} /> Remove
                </button>
              )}
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/avif,image/*"
              onChange={handleFileInputChange}
              className="hidden"
            />

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDropPhoto}
              className={`rounded-xl border border-dashed p-3.5 transition-colors flex flex-col sm:flex-row items-center gap-3.5 ${
                dragActive
                  ? 'border-[#15803D] bg-green-50/50'
                  : 'border-stone-300 bg-[#F8F7F5]/70'
              }`}
            >
              {/* Live Website-Scaled Preview */}
              <div className="w-24 h-24 aspect-square rounded-lg overflow-hidden bg-white border border-[#E5E2DC] shrink-0 flex items-center justify-center">
                {uploadingImage ? (
                  <Loader2 className="w-5 h-5 text-[#15803D] animate-spin" />
                ) : itemImage && !previewBroken ? (
                  <img
                    src={itemImage}
                    alt={itemName || 'Dish photo preview'}
                    referrerPolicy="no-referrer"
                    onError={() => setPreviewBroken(true)}
                    className="w-full h-full object-cover object-center"
                  />
                ) : (
                  <ImagePlus className="w-6 h-6 text-stone-400" strokeWidth={1.5} />
                )}
              </div>

              <div className="flex-1 min-w-0 w-full space-y-2 text-center sm:text-left">
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                  <button
                    type="button"
                    disabled={uploadingImage}
                    onClick={() => fileInputRef.current?.click()}
                    className="h-9 px-3.5 text-xs font-semibold text-white bg-stone-900 hover:bg-stone-800 disabled:opacity-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {uploadingImage ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" strokeWidth={1.75} />
                    )}
                    {uploadingImage ? 'Scaling & Uploading...' : itemImage ? 'Change Photo' : 'Upload Photo'}
                  </button>

                  {rawImageFile && (
                    <div className="inline-flex items-center p-0.5 bg-[#EAE7E1] rounded-lg text-[11px]">
                      <button
                        type="button"
                        disabled={uploadingImage}
                        onClick={() => handleFitModeChange('cover')}
                        className={`h-7 px-2.5 font-semibold rounded-md cursor-pointer ${
                          imageFitMode === 'cover' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-600'
                        }`}
                      >
                        Fill Frame
                      </button>
                      <button
                        type="button"
                        disabled={uploadingImage}
                        onClick={() => handleFitModeChange('contain')}
                        className={`h-7 px-2.5 font-semibold rounded-md cursor-pointer ${
                          imageFitMode === 'contain' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-600'
                        }`}
                      >
                        Full Photo
                      </button>
                    </div>
                  )}
                </div>

                <p className="text-xs text-stone-500 leading-relaxed">
                  {imageMeta
                    ? `Auto-scaled to ${imageMeta.width}×${imageMeta.height}px (${imageMeta.sizeKb} KB) for fast mobile menus.`
                    : 'Choose from gallery/camera or drop a JPG, PNG, or WebP photo. Any size automatically scales cleanly to fit.'}
                </p>
              </div>
            </div>

            {/* Optional quick presets & URL fallback */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-stone-500 mr-1">Quick presets:</span>
              {PRESET_DISH_IMAGES.map((img) => (
                <button
                  key={img.url}
                  type="button"
                  onClick={() => {
                    setItemImage(img.url);
                    setRawImageFile(null);
                    setImageMeta(null);
                    setPreviewBroken(false);
                  }}
                  className={`h-7 px-2 text-[11px] font-medium rounded-md border cursor-pointer ${
                    itemImage === img.url
                      ? 'border-[#15803D] bg-green-50 text-[#15803D]'
                      : 'border-[#E5E2DC] text-stone-600 hover:bg-stone-50'
                  }`}
                >
                  {img.label}
                </button>
              ))}
            </div>

            <input
              id="dish-img"
              value={itemImage}
              onChange={(e) => {
                setItemImage(e.target.value);
                setRawImageFile(null);
                setImageMeta(null);
                setPreviewBroken(false);
              }}
              placeholder="Or paste an image URL (https://...)"
              className="w-full h-9 px-3 text-xs font-mono text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
            />
          </div>

          {/* Custom Sizes / Variants (only when Single Price mode is used) */}
          {pricingMode === 'single' && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-stone-800">Custom Sizes (optional price delta)</span>
                <button
                  type="button"
                  onClick={() => setVariantsDraft([...variantsDraft, { name: '', priceDelta: '0' }])}
                  className="text-xs font-semibold text-[#15803D] hover:underline cursor-pointer"
                >
                  + Add Size
                </button>
              </div>
              {variantsDraft.map((v, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <input
                    value={v.name}
                    aria-label={`Size ${idx + 1} label`}
                    onChange={(e) =>
                      setVariantsDraft(
                        variantsDraft.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row)),
                      )
                    }
                    placeholder="Size name"
                    className="flex-1 h-9 px-3 text-xs text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
                  />
                  <input
                    type="number"
                    value={v.priceDelta}
                    aria-label={`Size ${idx + 1} price delta`}
                    onChange={(e) =>
                      setVariantsDraft(
                        variantsDraft.map((row, i) => (i === idx ? { ...row, priceDelta: e.target.value } : row)),
                      )
                    }
                    className="w-24 h-9 px-2.5 text-xs font-mono tabular-nums text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
                  />
                  <button
                    type="button"
                    disabled={variantsDraft.length <= 1}
                    onClick={() => setVariantsDraft(variantsDraft.filter((_, i) => i !== idx))}
                    aria-label={`Remove size ${idx + 1}`}
                    className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-stone-500 hover:text-red-700 hover:bg-red-50 disabled:opacity-30 cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Add-ons */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-stone-800">Add-ons / Extra Toppings</span>
              <button
                type="button"
                onClick={() => setAddonsDraft([...addonsDraft, { name: '', price: '0' }])}
                className="text-xs font-semibold text-[#15803D] hover:underline cursor-pointer"
              >
                + Add Topping
              </button>
            </div>
            {addonsDraft.map((a, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <input
                  value={a.name}
                  aria-label={`Add-on ${idx + 1} name`}
                  onChange={(e) =>
                    setAddonsDraft(
                      addonsDraft.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row)),
                    )
                  }
                  placeholder="Topping name"
                  className="flex-1 h-9 px-3 text-xs text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
                />
                <input
                  type="number"
                  min="0"
                  value={a.price}
                  aria-label={`Add-on ${idx + 1} price`}
                  onChange={(e) =>
                    setAddonsDraft(
                      addonsDraft.map((row, i) => (i === idx ? { ...row, price: e.target.value } : row)),
                    )
                  }
                  className="w-24 h-9 px-2.5 text-xs font-mono tabular-nums text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
                />
                <button
                  type="button"
                  onClick={() => setAddonsDraft(addonsDraft.filter((_, i) => i !== idx))}
                  aria-label={`Remove add-on ${idx + 1}`}
                  className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-stone-500 hover:text-red-700 hover:bg-red-50 cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                </button>
              </div>
            ))}
          </div>

          <div>
            <label htmlFor="dish-custom" className="block text-xs font-medium text-stone-700 mb-1.5">
              Customization Note <span className="text-stone-400">(optional)</span>
            </label>
            <input
              id="dish-custom"
              value={itemCustom}
              onChange={(e) => setItemCustom(e.target.value)}
              className="w-full h-10 px-3 text-xs text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E2DC]">
            <button
              type="button"
              onClick={() => setItemModalOpen(false)}
              className="h-10 px-4 text-xs font-medium text-stone-700 border border-stone-300 rounded-lg hover:bg-stone-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingItem || uploadingImage}
              className="h-10 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              {savingItem && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Save Dish
            </button>
          </div>
        </form>
      </ModalShell>

      {/* Destructive Delete Confirmation */}
      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title={confirmDelete?.type === 'category' ? 'Delete menu category?' : 'Delete menu dish?'}
        description={
          confirmDelete?.type === 'category'
            ? `Deleting "${confirmDelete.name}" will permanently remove this category and all dishes inside it from live table menus.`
            : `Deleting "${confirmDelete?.name || ''}" will remove it from live table menus immediately.`
        }
        confirmLabel="Delete"
        loading={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setConfirmDelete(null)}
      />
    </div>
  );
}
