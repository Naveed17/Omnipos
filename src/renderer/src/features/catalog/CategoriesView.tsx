import React, { useState, useMemo, useEffect } from 'react';
import {
  makeStyles,
  tokens,
  Button,
  Subtitle1,
  Body1,
  Caption1,
  Dialog,
  DialogSurface,
  DialogBody,
  DialogTitle,
  DialogContent,
  DialogActions,
  mergeClasses,
} from '@fluentui/react-components';
import {
  Add20Regular,
  Delete20Regular,
  Edit20Regular,
  Food24Regular,
  BuildingRetail24Regular,
  Dismiss16Regular,
  Tag20Regular,
  LockClosed16Regular,
  Flash20Regular,
  Sparkle20Regular,
  GridKanban20Regular,
} from '@fluentui/react-icons';
import {
  Footprints,
  Shirt,
  ShoppingBag,
  Palette,
  HeartPulse,
  Smartphone,
  Cake,
  Utensils,
  Wrench,
  Zap,
  Camera,
  Package,
} from 'lucide-react';
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { posApi } from '@/lib/api';
import { PosBoardDialog } from '@/features/catalog/PosBoardDialog';
import { Category, Product, ModuleKey, CategoryProfile } from '@shared/types';
import { uid } from '@/lib/utils';
import { TablePageSkeleton } from '@/components/skeletons/PageSkeletons';
import {
  CATEGORY_PROFILES,
  detectCategoryProfile,
  getFilteredProfileOptions,
  resolveStoreModules,
  type ProfileOption,
} from '@/lib/categoryProfiles';
import { CustomInput, CustomSelect } from '@/components/ui';
import { useLicense } from '@/features/auth/LicenseModulesContext';
import { useAppToast, useConfirmDialog } from '../../context/AppNotificationContext';

const categorySchema = z.object({
  name: z.string().min(2, 'Category name must be at least 2 characters'),
  module: z.enum(['fastfood', 'minimart']),
  profile: z.enum([
    'footwear',
    'apparel',
    'grocery',
    'cosmetics',
    'pharmacy',
    'electronics',
    'bakery',
    'food',
    'hardware',
    'electric',
    'cctv',
    'standard',
  ]).default('standard'),
});
type CategoryFormData = z.infer<typeof categorySchema>;

import {
  useCategoriesStyles,
  getAccentIconStyle,
  getAccentBadgeStyle,
} from './categories.styles';
import {
  CategoryUnitsVariantsPicker,
  getDefaultCategoryUnitsAndSizes,
} from './CategoryUnitsVariantsPicker';

function renderProfileIcon(iconName: string, size = 18, color?: string) {
  const props = { size, color, strokeWidth: 2 };
  switch (iconName) {
    case 'Footprints': return <Footprints {...props} />;
    case 'Shirt': return <Shirt {...props} />;
    case 'ShoppingBag': return <ShoppingBag {...props} />;
    case 'Palette': return <Palette {...props} />;
    case 'HeartPulse': return <HeartPulse {...props} />;
    case 'Smartphone': return <Smartphone {...props} />;
    case 'Cake': return <Cake {...props} />;
    case 'Utensils': return <Utensils {...props} />;
    case 'Wrench': return <Wrench {...props} />;
    case 'Zap': return <Zap {...props} />;
    case 'Camera': return <Camera {...props} />;
    default: return <Package {...props} />;
  }
}

export function CategoriesView(): React.JSX.Element {
  const styles = useCategoriesStyles();
  const queryClient = useQueryClient();
  const { notifySuccess, notifyError, notifyWarning } = useAppToast();
  // Rename / edit units & variants / delete-with-move
  const [renameCat, setRenameCat] = useState<Category | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [editUnits, setEditUnits] = useState<string[]>(['PCS']);
  const [editSizes, setEditSizes] = useState<string[]>([]);
  const [draftUnits, setDraftUnits] = useState<string[]>(['PCS']);
  const [draftSizes, setDraftSizes] = useState<string[]>([]);
  const [deletingCat, setDeletingCat] = useState<Category | null>(null);
  const [moveTarget, setMoveTarget] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const confirmModal = useConfirmDialog();
  const { can, businessProfiles = ['standard', 'food'], refreshModules } = useLicense();
  const hasFastFood = can('fastfood');
  const hasOmnimart = can('omnimart');
  const storeMod = React.useMemo(
    () => resolveStoreModules(hasFastFood, hasOmnimart, businessProfiles),
    [hasFastFood, hasOmnimart, businessProfiles],
  );

  useEffect(() => {
    void refreshModules();
  }, [refreshModules]);

  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [isCustomName, setIsCustomName] = useState(false);
  const [targetModule, setTargetModule] = useState<ModuleKey>(storeMod.defaultModule);

  useEffect(() => {
    if (!isDialogOpen) {
      setTargetModule(storeMod.defaultModule);
    }
  }, [storeMod.defaultModule, isDialogOpen]);
  const [boardModule, setBoardModule] = useState<ModuleKey | null>(null);

  const { data: categories = [], isLoading: isLoadingCategories } = useQuery<Category[]>({
    queryKey: ['categories'],
    placeholderData: keepPreviousData,
    queryFn: () => posApi.fetchCategories(),
  });

  const { data: products = [], isLoading: isLoadingProducts } = useQuery<Product[]>({
    queryKey: ['products'],
    placeholderData: keepPreviousData,
    queryFn: () => posApi.fetchProducts(),
  });

  const categoryForm = useForm<CategoryFormData>({
    resolver: zodResolver(categorySchema) as any,
    defaultValues: {
      name: '',
      module: hasFastFood ? 'fastfood' : 'minimart',
      profile: hasFastFood ? 'food' : 'standard',
    },
  });

  const createCategoryMutation = useMutation({
    mutationFn: async (data: CategoryFormData) => {
      const newCat: Category = {
        id: uid('cat_'),
        module: data.module,
        name: data.name.trim(),
        profile: data.profile,
        suggestedSizes: draftSizes,
        suggestedUnits: draftUnits.length > 0 ? draftUnits : ['PCS'],
      };
      return await posApi.saveCategory(newCat);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['categories'] });
      await queryClient.refetchQueries({ queryKey: ['categories'] });
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('pos_inventory_updated'));
      }
      setIsDialogOpen(false);
      categoryForm.reset();
      setIsCustomName(false);
      notifySuccess('Category created successfully');
    },
    onError: (err: any) => {
      notifyError(err.message || 'Failed to create category');
    },
  });

  const deleteCategoryMutation = useMutation({
    mutationFn: (id: string) => posApi.deleteCategory(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['categories'] });
      await queryClient.refetchQueries({ queryKey: ['categories'] });
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('pos_inventory_updated'));
      }
      notifySuccess('Category deleted successfully');
    },
    onError: (err: any) => {
      notifyError(err.message || 'Failed to delete category');
    },
  });

  const watchedCategoryModule = categoryForm.watch('module') || targetModule;

  // Profile options matching the current store module (fastfood vs minimart) filtered by active businessProfiles from license
  const filteredProfileOptions = React.useMemo<ProfileOption[]>(() => {
    return getFilteredProfileOptions(watchedCategoryModule, businessProfiles);
  }, [watchedCategoryModule, businessProfiles]);

  const watchedCategoryProfile = categoryForm.watch('profile') || (watchedCategoryModule === 'fastfood' ? 'food' : 'standard');
  const watchedCategoryName = categoryForm.watch('name') || '';
  const currentProfileConfig = CATEGORY_PROFILES[watchedCategoryProfile as CategoryProfile] || CATEGORY_PROFILES.standard;

  useEffect(() => {
    if (!isDialogOpen) return;
    const defaults = getDefaultCategoryUnitsAndSizes(watchedCategoryName, watchedCategoryProfile as CategoryProfile);
    setDraftUnits(defaults.units);
    setDraftSizes(defaults.sizes);
  }, [isDialogOpen, watchedCategoryName, watchedCategoryProfile]);

  // Target Store Module options derived strictly from active license modules & businessProfiles
  const moduleOptions = storeMod.moduleOptions;

  const existingCategoryNames = React.useMemo(() => {
    return new Set(categories.filter((c) => c.module === watchedCategoryModule).map((c) => c.name.toLowerCase().trim()));
  }, [categories, watchedCategoryModule]);

  const { data: defaultTemplates = [] } = useQuery({
    queryKey: ['default-category-templates', watchedCategoryProfile, watchedCategoryModule],
    queryFn: () => posApi.fetchDefaultCategories(watchedCategoryProfile, watchedCategoryModule),
  });

  const defaultCategoryOptions = React.useMemo(() => {
    const list = defaultTemplates.length > 0
      ? defaultTemplates.map((t) => t.name)
      : (CATEGORY_PROFILES[watchedCategoryProfile as CategoryProfile]?.defaultCategories || []);

    return list.map((catName) => {
      const isAlreadyAdded = existingCategoryNames.has(catName.toLowerCase().trim());
      return {
        value: catName,
        label: isAlreadyAdded ? `${catName} (Already Added)` : catName,
        disabled: isAlreadyAdded,
      };
    });
  }, [defaultTemplates, watchedCategoryProfile, existingCategoryNames]);

  const handleOpenDialog = (module?: ModuleKey) => {
    const selectedModule: ModuleKey = module || storeMod.defaultModule;
    const available = getFilteredProfileOptions(selectedModule, businessProfiles);
    const selectedProfile: CategoryProfile =
      available[0]?.value || (selectedModule === 'fastfood' ? 'food' : 'standard');

    setTargetModule(selectedModule);
    setIsCustomName(false);

    const config = CATEGORY_PROFILES[selectedProfile] || CATEGORY_PROFILES.standard;
    const catList = config.defaultCategories || [];
    const existingInMod = new Set(categories.filter((c) => c.module === selectedModule).map((c) => c.name.toLowerCase().trim()));
    const firstAvailable = catList.find((name) => !existingInMod.has(name.toLowerCase().trim())) || catList[0] || '';

    categoryForm.reset({
      name: firstAvailable,
      module: selectedModule,
      profile: selectedProfile,
    });
    setIsDialogOpen(true);
  };

  useEffect(() => {
    if (isDialogOpen && defaultCategoryOptions.length > 0 && !isCustomName) {
      const currentName = categoryForm.getValues('name');
      const currentOpt = defaultCategoryOptions.find((opt) => opt.value === currentName);
      if (!currentOpt || currentOpt.disabled) {
        const firstAvail = defaultCategoryOptions.find((opt) => !opt.disabled)?.value || defaultCategoryOptions[0].value;
        categoryForm.setValue('name', firstAvail);
      }
    }
  }, [isDialogOpen, defaultCategoryOptions, categoryForm, isCustomName]);

  const onCategorySubmit = (data: CategoryFormData) => {
    const dup = categories.find((c) => c.module === data.module && c.name.trim().toLowerCase() === data.name.trim().toLowerCase());
    if (dup) {
      notifyWarning(`A category named "${dup.name}" already exists.`);
      return;
    }
    createCategoryMutation.mutate(data);
  };

  // Items are filed by category name; count only this department's items
  const countFor = (cat: Category) => products.filter((p) => p.category === cat.name && (p.module || 'minimart') === cat.module).length;

  const refreshAll = async () => {
    await queryClient.invalidateQueries({ queryKey: ['categories'] });
    await queryClient.invalidateQueries({ queryKey: ['products'] });
    await queryClient.refetchQueries({ queryKey: ['categories'] });
    await queryClient.refetchQueries({ queryKey: ['products'] });
  };

  const requestDelete = async (cat: Category) => {
    if (countFor(cat) > 0) {
      setDeletingCat(cat);
      setMoveTarget('');
      return;
    }
    const ok = await confirmModal({
      title: 'Delete category',
      message: `Delete category "${cat.name}"? It has no items.`,
      confirmLabel: 'Delete category',
      intent: 'danger',
    });
    if (ok) deleteCategoryMutation.mutate(cat.id);
  };

  const confirmDeleteWithMove = async () => {
    if (!deletingCat || !moveTarget) return;
    setIsBusy(true);
    try {
      const { moved } = await posApi.deleteCategory(deletingCat.id, moveTarget);
      await refreshAll();
      notifySuccess(`"${deletingCat.name}" deleted. ${moved} item(s) moved to "${moveTarget}".`);
      setDeletingCat(null);
    } catch (err: any) {
      notifyError(err?.message || 'Could not delete the category');
    } finally {
      setIsBusy(false);
    }
  };

  const openEditCategory = (cat: Category) => {
    const activeProf = detectCategoryProfile(cat.name, cat.profile);
    const defaults = getDefaultCategoryUnitsAndSizes(cat.name, activeProf);
    setRenameCat(cat);
    setRenameValue(cat.name);
    setEditUnits(cat.suggestedUnits && cat.suggestedUnits.length > 0 ? [...cat.suggestedUnits] : defaults.units);
    setEditSizes(cat.suggestedSizes !== undefined ? [...cat.suggestedSizes] : defaults.sizes);
  };

  const confirmRename = async () => {
    if (!renameCat) return;
    const name = renameValue.trim();
    if (!name) {
      setRenameCat(null);
      return;
    }
    const dup = categories.find((c) => c.id !== renameCat.id && c.module === renameCat.module && c.name.trim().toLowerCase() === name.toLowerCase());
    if (dup) {
      notifyWarning(`A category named "${dup.name}" already exists.`);
      return;
    }
    setIsBusy(true);
    try {
      const count = countFor(renameCat);
      await posApi.saveCategory({
        ...renameCat,
        name,
        suggestedUnits: editUnits.length > 0 ? editUnits : ['PCS'],
        suggestedSizes: editSizes,
      });
      await refreshAll();
      notifySuccess(`Category "${name}" updated${name !== renameCat.name && count ? `; ${count} item(s) moved with it` : ''}.`);
      setRenameCat(null);
    } catch (err: any) {
      notifyError(err?.message || 'Could not update the category');
    } finally {
      setIsBusy(false);
    }
  };

  if ((isLoadingCategories || isLoadingProducts) && categories.length === 0) {
    return <TablePageSkeleton />;
  }

  const fastFoodCategories = categories.filter((c) => c.module === 'fastfood');
  const omnimartCategories = categories.filter((c) => c.module === 'minimart');

  return (
    <div className={`${styles.container} no-scrollbar`}>
      {/* ── Page Header ────────────────────────────────────────── */}
      <div className={styles.pageHeader}>
        <div>
          <Subtitle1 as="h1" className={styles.headerTitle}>
            Store Categories Manager
          </Subtitle1>
          <Caption1 as="p" className={styles.headerSubtitle}>
            Configure and organize category classifications across active store departments
          </Caption1>
        </div>

        <div>
          <Button
            appearance="primary"
            icon={<Add20Regular />}
            className={styles.primaryBtn}
            onClick={() => handleOpenDialog()}
          >
            + New Category
          </Button>
        </div>
      </div>

      {/* ── Fast Food Categories Section ──────────────────────── */}
      {storeMod.allowFastFood && (
        <div className={styles.sectionBox}>
          <div className={styles.sectionTitle}>
            <Food24Regular className={styles.sectionIconRed} />
            <span>Fast Food Categories ({fastFoodCategories.length})</span>
            <Button
              size="small"
              appearance="subtle"
              className={styles.sectionAddBtn}
              onClick={() => handleOpenDialog('fastfood')}
            >
              + Add Food Category
            </Button>
            {hasFastFood && (
              <Button size="small" appearance="subtle" icon={<GridKanban20Regular />} onClick={() => setBoardModule('fastfood')} title="Tile colour, icon and order on the POS screen">
                POS board
              </Button>
            )}
          </div>
          <div className={styles.categoryGrid}>
            {fastFoodCategories.map((cat) => {
              const count = countFor(cat);
              const activeProfile = detectCategoryProfile(cat.name, cat.profile);
              const profileConfig = CATEGORY_PROFILES[activeProfile] || CATEGORY_PROFILES.standard;

              return (
                <div key={cat.id} className={styles.categoryCard}>
                  <div className={styles.categoryCardLeft}>
                    <div
                      className={styles.tagIconBox}
                      style={getAccentIconStyle(profileConfig.accentColor)}
                    >
                      {renderProfileIcon(profileConfig.icon, 18, profileConfig.accentColor)}
                    </div>
                    <div className={styles.categoryInfo}>
                      <Body1 className={styles.categoryTitle}>{cat.name}</Body1>
                      <div className={styles.categoryMetaRow}>
                        <span
                          className={styles.profileBadge}
                          style={getAccentBadgeStyle(profileConfig.accentColor)}
                        >
                          {profileConfig.shortTag}
                        </span>
                        <Caption1 className={styles.productCountText}>
                          • {count} product{count !== 1 ? 's' : ''}
                        </Caption1>
                      </div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 2 }}>
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<Edit20Regular />}
                      onClick={() => openEditCategory(cat)}
                      title="Edit category, units & variants"
                      aria-label={`Edit ${cat.name}`}
                    />
                    <Button
                      size="small"
                      appearance="subtle"
                      className={styles.deleteActionBtn}
                      icon={<Delete20Regular />}
                      onClick={() => requestDelete(cat)}
                      title="Delete category"
                      aria-label={`Delete ${cat.name}`}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Omnimart / Retail Categories Section ──────────────── */}
      {storeMod.allowMinimart && (
        <div className={`${styles.sectionBox} ${styles.sectionBoxSpaced}`}>
          <div className={styles.sectionTitle}>
            <BuildingRetail24Regular className={styles.sectionIconRed} />
            <span>{storeMod.shortRetailLabel} Categories ({omnimartCategories.length})</span>
            <Button
              size="small"
              appearance="subtle"
              className={styles.sectionAddBtn}
              onClick={() => handleOpenDialog('minimart')}
            >
              + Add {storeMod.shortRetailLabel} Category
            </Button>
            {hasOmnimart && (
              <Button size="small" appearance="subtle" icon={<GridKanban20Regular />} onClick={() => setBoardModule('minimart')} title="Tile colour, icon and order on the POS screen">
                POS board
              </Button>
            )}
          </div>
          <div className={styles.categoryGrid}>
            {omnimartCategories.map((cat) => {
              const count = countFor(cat);
              const activeProfile = detectCategoryProfile(cat.name, cat.profile);
              const profileConfig = CATEGORY_PROFILES[activeProfile] || CATEGORY_PROFILES.standard;

              return (
                <div key={cat.id} className={styles.categoryCard}>
                  <div className={styles.categoryCardLeft}>
                    <div
                      className={styles.tagIconBox}
                      style={getAccentIconStyle(profileConfig.accentColor)}
                    >
                      {renderProfileIcon(profileConfig.icon, 18, profileConfig.accentColor)}
                    </div>
                    <div className={styles.categoryInfo}>
                      <Body1 className={styles.categoryTitle}>{cat.name}</Body1>
                      <div className={styles.categoryMetaRow}>
                        <span
                          className={styles.profileBadge}
                          style={getAccentBadgeStyle(profileConfig.accentColor)}
                        >
                          {profileConfig.shortTag}
                        </span>
                        <Caption1 className={styles.productCountText}>
                          • {count} product{count !== 1 ? 's' : ''}
                        </Caption1>
                      </div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 2 }}>
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<Edit20Regular />}
                      onClick={() => openEditCategory(cat)}
                      title="Edit category, units & variants"
                      aria-label={`Edit ${cat.name}`}
                    />
                    <Button
                      size="small"
                      appearance="subtle"
                      className={styles.deleteActionBtn}
                      icon={<Delete20Regular />}
                      onClick={() => requestDelete(cat)}
                      title="Delete category"
                      aria-label={`Delete ${cat.name}`}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Create Category Dialog ─────────────────────────────── */}
      <Dialog open={isDialogOpen} onOpenChange={(_, data) => setIsDialogOpen(data.open)}>
        <DialogSurface className={styles.dialogSurface}>
          <form onSubmit={categoryForm.handleSubmit(onCategorySubmit)} className={styles.dialogForm}>
            {/* Modal Header */}
            <div className={styles.dialogHeader}>
              <div className={styles.dialogHeaderLeft}>
                <div className={styles.dialogIconBox}>
                  <Tag20Regular />
                </div>
                <div>
                  <div className={styles.dialogTitleText}>Create New Category</div>
                  <div className={styles.dialogSubtitleText}>
                    Configure classification &amp; presets for {targetModule === 'fastfood' ? storeMod.fastfoodLabel : storeMod.minimartLabel}
                  </div>
                </div>
              </div>

              <Button
                size="small"
                appearance="subtle"
                icon={<Dismiss16Regular />}
                onClick={() => setIsDialogOpen(false)}
                type="button"
              />
            </div>

            {/* Form Fields with Floating Notch Labels */}
            <div className={styles.dialogFieldsContainer}>
              {/* 1. Target Store Module (shown only when multiple modules are active) */}
              {storeMod.hasMultipleModules && (
                <Controller
                  control={categoryForm.control}
                  name="module"
                  render={({ field }) => (
                    <CustomSelect
                      label="Target Store Module"
                      required
                      value={field.value}
                      options={moduleOptions}
                      onChange={(val) => {
                        const newMod = val as ModuleKey;
                        field.onChange(newMod);
                        setTargetModule(newMod);
                        const available = getFilteredProfileOptions(newMod, businessProfiles);
                        const defaultProf = available[0]?.value || (newMod === 'fastfood' ? 'food' : 'standard');
                        categoryForm.setValue('profile', defaultProf);
                      }}
                    />
                  )}
                />
              )}

              {/* 2. Industry Profile */}
              <div>
                <Controller
                  control={categoryForm.control}
                  name="profile"
                  render={({ field }) => (
                    <CustomSelect
                      label="Industry Profile (Size & Unit Presets)"
                      value={
                        filteredProfileOptions.some((opt) => opt.value === field.value)
                          ? field.value
                          : (filteredProfileOptions[0]?.value || (watchedCategoryModule === 'fastfood' ? 'food' : 'standard'))
                      }
                      onChange={(val) => {
                        const newProf = val as CategoryProfile;
                        field.onChange(newProf);
                        if (!isCustomName) {
                          const pConfig = CATEGORY_PROFILES[newProf] || CATEGORY_PROFILES.standard;
                          const defaults = pConfig.defaultCategories || [];
                          const existingInMod = new Set(
                            categories.filter((c) => c.module === categoryForm.getValues('module')).map((c) => c.name.toLowerCase().trim())
                          );
                          const firstAvail = defaults.find((n) => !existingInMod.has(n.toLowerCase().trim())) || defaults[0] || '';
                          if (firstAvail) {
                            categoryForm.setValue('name', firstAvail);
                          }
                        }
                      }}
                      options={filteredProfileOptions.map((opt) => ({
                        value: opt.value,
                        label: opt.label,
                      }))}
                    />
                  )}
                />
              </div>

              {/* 3. Select Category */}
              <div>
                <div className={styles.catFormHintRow}>
                  <span className={styles.catFormHintText}>
                    {isCustomName ? 'Type any custom category name' : 'Choose preset category or type custom'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setIsCustomName(!isCustomName);
                      if (!isCustomName) {
                        categoryForm.setValue('name', '');
                      } else {
                        categoryForm.setValue('name', defaultCategoryOptions[0]?.value || '');
                      }
                    }}
                    className={styles.catFormToggleBtn}
                  >
                    {isCustomName ? '← Choose from Presets' : '+ Custom Name'}
                  </button>
                </div>
                {isCustomName ? (
                  <Controller
                    control={categoryForm.control}
                    name="name"
                    render={({ field }) => (
                      <CustomInput
                        label="Category Name"
                        required
                        autoFocus
                        placeholder="Enter category name..."
                        value={field.value}
                        onChange={(e) => field.onChange(e.target.value)}
                        error={categoryForm.formState.errors.name?.message}
                      />
                    )}
                  />
                ) : (
                  <Controller
                    control={categoryForm.control}
                    name="name"
                    render={({ field }) => (
                      <CustomSelect
                        label="Select Category"
                        required
                        value={field.value}
                        onChange={(val) => field.onChange(val)}
                        options={defaultCategoryOptions}
                        error={categoryForm.formState.errors.name?.message}
                      />
                    )}
                  />
                )}
              </div>

              {/* 4. Selectable Units & Variants for this Category */}
              <CategoryUnitsVariantsPicker
                selectedUnits={draftUnits}
                onChangeUnits={setDraftUnits}
                selectedSizes={draftSizes}
                onChangeSizes={setDraftSizes}
                profileSuggestedUnits={currentProfileConfig?.suggestedUnits || []}
                profileSuggestedSizes={currentProfileConfig?.suggestedSizes || []}
              />
            </div>

            {/* Modal Actions */}
            <div className={styles.dialogActionsRow}>
              <Button
                appearance="subtle"
                type="button"
                onClick={() => setIsDialogOpen(false)}
                className={styles.dialogCancelBtn}
              >
                Cancel
              </Button>
              <Button
                appearance="primary"
                type="submit"
                disabled={createCategoryMutation.isPending}
                className={styles.dialogSaveBtn}
              >
                {createCategoryMutation.isPending ? 'Saving...' : 'Save Category'}
              </Button>
            </div>
          </form>
        </DialogSurface>
      </Dialog>
      <Dialog open={!!renameCat} onOpenChange={(_, d) => !d.open && setRenameCat(null)}>
        <DialogSurface style={{ maxWidth: 560, width: '94vw' }}>
          <DialogBody>
            <DialogTitle>Edit Category, Units &amp; Variants</DialogTitle>
            <DialogContent style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <CustomInput label="Category name" value={renameValue} onChange={(e) => setRenameValue(e.target.value)} autoFocus />
                {renameCat && renameValue.trim() && renameValue.trim() !== renameCat.name && countFor(renameCat) > 0 && (
                  <Caption1 style={{ display: 'block', marginTop: 6, color: tokens.colorNeutralForeground3 }}>
                    Its {countFor(renameCat)} item(s) move to the new name.
                  </Caption1>
                )}
              </div>
              {renameCat && (() => {
                const prof = detectCategoryProfile(renameCat.name, renameCat.profile);
                const pConf = CATEGORY_PROFILES[prof] || CATEGORY_PROFILES.standard;
                return (
                  <CategoryUnitsVariantsPicker
                    selectedUnits={editUnits}
                    onChangeUnits={setEditUnits}
                    selectedSizes={editSizes}
                    onChangeSizes={setEditSizes}
                    profileSuggestedUnits={pConf.suggestedUnits || []}
                    profileSuggestedSizes={pConf.suggestedSizes || []}
                  />
                );
              })()}
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setRenameCat(null)}>
                Cancel
              </Button>
              <Button appearance="primary" onClick={confirmRename} disabled={isBusy || !renameValue.trim()}>
                Save Changes
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      <Dialog open={!!deletingCat} onOpenChange={(_, d) => !d.open && setDeletingCat(null)}>
        <DialogSurface style={{ maxWidth: 460 }}>
          <DialogBody>
            <DialogTitle>Delete "{deletingCat?.name}"</DialogTitle>
            <DialogContent>
              <Caption1 style={{ display: 'block', marginBottom: 10 }}>
                {deletingCat ? countFor(deletingCat) : 0} item(s) are in this category. Choose where they go; then the category is deleted.
              </Caption1>
              <CustomSelect
                label="Move items to"
                value={moveTarget}
                onChange={setMoveTarget}
                options={[
                  { value: '', label: 'Choose a category…' },
                  ...categories
                    .filter((c) => deletingCat && c.module === deletingCat.module && c.id !== deletingCat.id)
                    .map((c) => ({ value: c.name, label: c.name })),
                ]}
              />
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setDeletingCat(null)}>
                Cancel
              </Button>
              <Button appearance="primary" onClick={confirmDeleteWithMove} disabled={isBusy || !moveTarget}>
                Move items &amp; delete
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      <PosBoardDialog
        open={boardModule !== null}
        module={boardModule ?? 'fastfood'}
        categories={categories}
        onClose={() => setBoardModule(null)}
        onSaved={() => notifySuccess('POS board saved')}
      />
    </div>
  );
}
