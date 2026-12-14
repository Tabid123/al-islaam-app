import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { format } from 'date-fns';
import { Filesystem, Directory } from '@/shims/capacitor';
import { Capacitor } from '@/shims/capacitor';
import { BottomNavigation } from '@/components/BottomNavigation';
import { showBannerAd, hideBannerAd } from '@/services/admob';
import { generateInvoiceImage } from '@/utils/invoiceGenerator';
import { downloadBlobInBrowser } from '@/utils/downloadFile';
import { fetchCustomerOrders, getCustomerPhones, normalizeSomaliPhone, watchCustomerOrders } from '@/lib/customerOrders';

// Helper function to get invoice image - uses cached URL if available, otherwise generates on-demand
const getInvoiceBlob = async (order: any): Promise<Blob> => {
  // If order has a cached invoice URL, fetch it
  if (order.invoice_url) {
    try {
      const response = await fetch(order.invoice_url);
      if (response.ok) {
        return await response.blob();
      }
    } catch (error) {
      console.log('Failed to fetch cached invoice, generating on-demand:', error);
    }
  }
  
  // Fallback: Generate invoice on-demand
  return generateInvoiceImage(order);
};


const OrderHistory = () => {
  const navigate = useNavigate();
  const {
    toast
  } = useToast();
  const [selectedOrder, setSelectedOrder] = useState<any>(null);
  const [orderHistory, setOrderHistory] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [fixOrder, setFixOrder] = useState<any>(null);
  const [fixPhone, setFixPhone] = useState('');
  const [fixSubmitting, setFixSubmitting] = useState(false);
  const [fixOtp, setFixOtp] = useState('');
  const [fixOtpPhone, setFixOtpPhone] = useState('');
  const [fixOtpSentAt, setFixOtpSentAt] = useState(0);
  const [reorderLoading, setReorderLoading] = useState(false);

  const openFixModal = (item: any, e: React.MouseEvent) => {
    e.stopPropagation();
    setFixOrder(item);
    setFixPhone(item.receiverPhone || '');
    setFixOtp('');
    setFixOtpPhone('');
    setFixOtpSentAt(0);
  };

  const submitFix = async () => {
    if (!fixOrder) return;
    if (fixSubmitting) return;
    const clean = normalizeSomaliPhone(fixPhone);
    if (!/^\d{9}$/.test(clean)) {
      toast({ title: 'Khalad', description: 'Lambar sax ah geli', variant: 'destructive' });
      return;
    }
    setFixSubmitting(true);
    try {
      // A locally stored phone or displayed verification code is not proof of ownership.
      const payer = normalizeSomaliPhone(fixOrder.senderPhone);
      if (!/^\d{9}$/.test(payer) || !getCustomerPhones().includes(payer)) {
        toast({ title: 'Khalad', description: 'Lambarka lacagta bixiyey lama helin. La xiriir maamulka.', variant: 'destructive' });
        return;
      }
      const phone = '+252' + payer;
      const { data: { user } } = await supabase.auth.getUser();
      if (!user?.phone_confirmed_at || normalizeSomaliPhone(user.phone) !== payer) {
        if (fixOtpPhone !== phone) {
          const { error } = await supabase.auth.signInWithOtp({ phone });
          if (error) {
            toast({ title: 'Khalad', description: 'SMS-ka xaqiijinta lama diri karin. La xiriir maamulka.', variant: 'destructive' });
            return;
          }
          setFixOtpPhone(phone);
          setFixOtpSentAt(Date.now());
          toast({ title: 'Code ayaa laguu diray', description: 'Geli code-ka SMS-ka lambarka lacagta bixiyey.' });
          return;
        }
        if (!/^\d{6}$/.test(fixOtp)) {
          toast({ title: 'Khalad', description: 'Geli code-ka 6-da lambar ah.', variant: 'destructive' });
          return;
        }
        const { data: verified, error } = await supabase.auth.verifyOtp({ phone, token: fixOtp, type: 'sms' });
        if (error || !verified.user?.phone_confirmed_at || normalizeSomaliPhone(verified.user.phone) !== payer) {
          toast({ title: 'Khalad', description: 'Code-ka sax ma aha ama wuu dhacay.', variant: 'destructive' });
          return;
        }
      }
      const { data, error } = await supabase.functions.invoke('customer-retry', {
        body: { order_id: fixOrder.id, receiver_phone: clean },
      });
      if (error) throw error;
      // Only a durable queue acknowledgement is success. The legacy Boolean
      // result merely confirms an order update, not that a delivery is queued.
      const result = data as { success?: boolean; queued?: boolean; message?: string; queue_id?: string } | boolean | null;
      if (result === true) {
        toast({ title: 'Xaqiijin ayaa loo baahan yahay', description: 'Dalabka waa la cusboonaysiiyey, balse dirista lama xaqiijin. La xiriir maamulka.', variant: 'destructive' });
        return;
      }
      if (typeof result !== 'object' || !result?.success || !result.queued || !result.queue_id) {
        toast({ title: 'Khalad', description: typeof result === 'object' && result?.message || 'Dalabka lama gelin safka dirista.', variant: 'destructive' });
        return;
      }
      toast({ title: '✅ Waa la dirayaa', description: 'Dalabkaaga waxaa la geliyey safka dirista' });
      setFixOrder(null);
      setFixPhone('');
      setOrderHistory(prev => prev.map(o => o.id === fixOrder.id ? { ...o, delivery_status: 'pending', receiverPhone: clean, phone: clean } : o));
    } catch (err: any) {
      toast({ title: 'Khalad', description: err.message || 'Ma suurogal ah', variant: 'destructive' });
    } finally {
      setFixSubmitting(false);
    }
  };

  const handleReorder = async (order: any) => {
    setReorderLoading(true);
    try {
      // 1) Find provider_id by matching provider name (case-insensitive) via public RPC
      const { data: providers, error: provErr } = await (supabase as any)
        .rpc('get_active_providers');
      if (provErr) throw provErr;

      const providerMatch = (providers || []).find(
        (p: any) => (p.provider_name || '').toLowerCase() === (order.provider || '').toLowerCase()
      );
      if (!providerMatch?.id) {
        toast({ title: 'Ma helin', description: 'Bixiyaha lama helin', variant: 'destructive' });
        navigate('/providers');
        return;
      }

      // 2) Find package_id by matching package name + data_amount for that provider
      const { data: packages, error: pkgErr } = await (supabase as any)
        .rpc('get_public_packages', { p_provider_id: providerMatch.id });
      if (pkgErr) throw pkgErr;

      const pkgMatch = (packages || []).find(
        (p: any) =>
          (p.package_name || '').toLowerCase() === (order.package || '').toLowerCase() &&
          (!order.data_amount || (p.data_amount || '').toLowerCase() === String(order.data_amount).toLowerCase())
      ) || (packages || []).find(
        (p: any) => (p.package_name || '').toLowerCase() === (order.package || '').toLowerCase()
      );

      if (!pkgMatch?.id) {
        toast({ title: 'Ma helin', description: 'Xirmadan hadda lama heli karo', variant: 'destructive' });
        navigate(`/packages/${providerMatch.id}`, {
          state: { providerName: order.provider }
        });
        return;
      }

      const receiverPhone = normalizeSomaliPhone(order.receiverPhone);
      const senderPhone = normalizeSomaliPhone(order.senderPhone);

      setSelectedOrder(null);
      navigate(`/packages/${providerMatch.id}`, {
        state: {
          providerName: order.provider,
          selectedPackageId: pkgMatch.id,
          receiverPhone,
          senderPhone,
          autoReorder: false
        }
      });
    } catch (err: any) {
      console.error('Error reordering:', err);
      toast({ title: 'Khalad', description: err?.message || 'Ma suurogal ah', variant: 'destructive' });
      navigate('/providers');
    } finally {
      setReorderLoading(false);
    }
  };

  // Show AdMob banner on mount, hide on unmount
  useEffect(() => {
    showBannerAd();
    return () => {
      hideBannerAd();
    };
  }, []);

  useEffect(() => {
    const fetchOrderHistory = async () => {
      const phones = getCustomerPhones();
      if (!phones.length) {
        setOrderHistory([]);
        setLoading(false);
        return;
      }
      try {
        const [ordersData, providerResult] = await Promise.all([
          fetchCustomerOrders(phones),
          // Include companies disabled for new purchases but present in history.
          supabase.from('providers_config').select('id,provider_name,provider_logo'),
        ]);
        if (providerResult.error) throw providerResult.error;
        const providersById = new Map((providerResult.data || []).map(provider => [provider.id, provider]));

        const formattedHistory = ordersData.map((order: any) => {
          const orderDate = new Date(order.created_at);
          const provider = providersById.get(order.provider_id);
          
          // Calculate expiry date by adding validity period from the package to the order date
          let expiryDate = new Date(orderDate);
          if (order.validity_days) {
            const validityString = String(order.validity_days).toLowerCase().trim();
            const validityMatch = validityString.match(/\d+/);
            
            if (validityMatch) {
              const validityValue = parseInt(validityMatch[0], 10);
              if (!isNaN(validityValue) && validityValue > 0) {
                // Check if it's hours (saac in Somali or hour/hours in English) - CHECK FIRST
                if (validityString.includes('saac') || validityString.includes('hour')) {
                  // Add hours
                  expiryDate = new Date(orderDate.getTime() + (validityValue * 60 * 60 * 1000));
                  console.log('Adding hours:', validityValue, 'to', orderDate, 'result:', expiryDate);
                } 
                // Check if it's weeks (usbuuc in Somali or week in English)
                else if (validityString.includes('usbuuc') || validityString.includes('week')) {
                  // Add weeks
                  expiryDate = new Date(orderDate.getTime() + (validityValue * 7 * 24 * 60 * 60 * 1000));
                  console.log('Adding weeks:', validityValue);
                }
                // Check if it's months (bil in Somali or month in English)
                else if (validityString.includes('bil') || validityString.includes('month')) {
                  // Add months
                  expiryDate = new Date(orderDate);
                  expiryDate.setMonth(expiryDate.getMonth() + validityValue);
                  console.log('Adding months:', validityValue);
                }
                else {
                  // Default to days (maalin in Somali or day in English)
                  expiryDate = new Date(orderDate.getTime() + (validityValue * 24 * 60 * 60 * 1000));
                  console.log('Adding days:', validityValue);
                }
              }
            }
          }
          
          return {
            id: order.id,
            provider: order.provider_name || provider?.provider_name || 'Unknown',
            logo: order.provider_logo || provider?.provider_logo || null,
            package: order.package_name,
            data_amount: order.data_amount,
            phone: order.receiver_phone,
            senderPhone: order.sender_phone || order.customer_phone,
            receiverPhone: order.receiver_phone,
            price: `$${order.selling_price}`,
            date: format(orderDate, 'dd/MM/yyyy'),
            dateTime: format(orderDate, 'dd/MM/yyyy-hh:mmaaa'),
            expiryDateTime: format(expiryDate, 'dd/MM/yyyy-hh:mmaaa'),
            transactionId: order.id.slice(0, 8).toUpperCase(),
            status: order.status,
            delivery_status: order.delivery_status || order.status,
            invoice_url: order.invoice_url || null,
            payment_source: order.payment_source || null
          };
        });
        setOrderHistory(formattedHistory);
      } catch (error) {
        console.error('Error fetching orders:', error);
        toast({
          title: 'Error',
          description: 'Failed to load order history',
          variant: 'destructive'
        });
      } finally {
        setLoading(false);
      }
    };
    fetchOrderHistory();
    
    return watchCustomerOrders('order-history-changes', fetchOrderHistory);
  }, [toast]);
  return <div className="min-h-screen bg-background pb-24">
      {/* Header with safe-area padding for Android 12+ */}
      <div style={{
        backgroundColor: '#006f00',
        paddingTop: 'calc(1rem + var(--effective-safe-area-top, 0px))',
        boxSizing: 'border-box' as const
      }} className="text-white py-4 px-4">
        <div className="flex items-center">
          <Button variant="ghost" size="icon" onClick={() => navigate(-1)} className="text-white hover:bg-white/20 mr-4">
            <ArrowLeft className="w-5 h-5" />
          </Button>
          <h1 className="text-lg font-medium">Dhaq dhaqaaqaaga</h1>
          <button
            onClick={() => navigate('/scheduled-orders')}
            className="ml-auto text-xs font-semibold bg-white/20 hover:bg-white/30 rounded-full px-3 py-1.5"
          >
            Qorsheysan
          </button>
        </div>
      </div>


      {/* History List */}
      <div className="p-4 space-y-3">
        {loading ? <div className="text-center py-8">
            <p className="text-muted-foreground">Loading...</p>
          </div> : orderHistory.length === 0 ? <div className="text-center py-8 space-y-3">
            <p className="text-muted-foreground">Wali dalabo ma samayn lambarkaan</p>
            <p className="text-xs text-muted-foreground">
              Lambarka: {localStorage.getItem('verifiedPhone')}
            </p>
            <Button onClick={() => navigate('/providers')} className="gradient-button text-white">
              Bilow Iibsashada
            </Button>
          </div> : orderHistory.map((item: any) => <div key={item.id} className="bg-card rounded-xl p-3 border shadow-sm cursor-pointer hover:shadow-md transition-shadow" onClick={() => setSelectedOrder(item)}>
              <div className="flex items-start justify-between gap-4">
                {/* Left side - Logo and Details */}
                <div className="flex items-start gap-3">
                  <div className="w-14 h-14 rounded-full border-2 border-green-500 flex items-center justify-center p-2 flex-shrink-0">
                    {item.logo ? <img src={item.logo} alt={item.provider} className="w-full h-full object-contain" /> : <div className="w-full h-full bg-primary/20 rounded-full flex items-center justify-center">
                        <span className="text-lg font-bold text-primary">{item.provider.charAt(0)}</span>
                      </div>}
                  </div>
                  <div className="flex flex-col gap-1">
                    <div className="font-semibold text-foreground text-base">
                      {item.package}
                    </div>
                    <div className="text-sm text-muted-foreground flex items-center gap-2 flex-wrap">
                      <span>{item.provider}</span>
                      {item.payment_source && <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                        item.payment_source === 'ussd_online' ? 'bg-blue-100 text-blue-700' :
                        item.payment_source === 'sms_offline' ? 'bg-orange-100 text-orange-700' :
                        item.payment_source === 'auto_topup' ? 'bg-cyan-100 text-cyan-700' :
                        item.payment_source === 'manual' ? 'bg-purple-100 text-purple-700' :
                        'bg-gray-100 text-gray-600'
                      }`}>{
                        item.payment_source === 'ussd_online' ? 'Online' :
                        item.payment_source === 'sms_offline' ? 'Offline' :
                        item.payment_source === 'auto_topup' ? 'Auto Top-Up' :
                        item.payment_source === 'manual' ? 'Manual' :
                        item.payment_source
                      }</span>}
                      <span className="flex items-center gap-1">
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <rect x="3" y="4" width="18" height="18" rx="2" ry="2" strokeWidth="2" />
                          <line x1="16" y1="2" x2="16" y2="6" strokeWidth="2" />
                          <line x1="8" y1="2" x2="8" y2="6" strokeWidth="2" />
                          <line x1="3" y1="10" x2="21" y2="10" strokeWidth="2" />
                        </svg>
                        {item.date}
                      </span>
                    </div>
                  </div>
                </div>
                
                {/* Right side - Price and Status */}
                <div className="flex flex-col items-end gap-2 flex-shrink-0">
                  <div className="text-lg font-bold text-primary">
                    {item.price}
                  </div>
                  <div className={`px-3 py-1 rounded-full text-xs font-medium ${
                    item.delivery_status === 'delivered' ? 'bg-green-100 text-green-700' : 
                    item.delivery_status === 'pending' || item.delivery_status === 'processing' ? 'bg-yellow-100 text-yellow-700' : 
                    'bg-red-100 text-red-700'
                  }`}>
                    {item.delivery_status === 'delivered' ? 'Delivered' : 
                     item.delivery_status === 'pending' || item.delivery_status === 'processing' ? 'Pending' : 'Failed'}
                  </div>
                </div>
              </div>
              {item.delivery_status !== 'delivered' && item.delivery_status !== 'pending' && item.delivery_status !== 'processing' && (
                <button
                  onClick={(e) => openFixModal(item, e)}
                  className="mt-3 w-full py-2 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
                >
                  🔧 Xali Dalabkaaga
                </button>
              )}
            </div>)}

      </div>

      {/* Invoice Modal */}
      {selectedOrder && <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-card rounded-2xl p-6 w-full max-w-md relative border border-border">
            <button onClick={() => setSelectedOrder(null)} className="absolute top-4 right-4 w-8 h-8 flex items-center justify-center rounded-full hover:bg-muted transition-colors">
              ✕
            </button>
            
            {/* Provider Logo */}
            <div className="flex justify-center mb-6">
              <div className="w-24 h-24 rounded-full border-4 border-primary/40 flex items-center justify-center p-4 bg-primary/5">
                {selectedOrder.logo ? <img src={selectedOrder.logo} alt={selectedOrder.provider} className="w-full h-full object-contain" /> : <div className="w-full h-full bg-primary/20 rounded-full flex items-center justify-center">
                    <span className="text-2xl font-bold text-primary">{selectedOrder.provider.charAt(0)}</span>
                  </div>}
              </div>
            </div>

            {/* Invoice Details */}
            <div className="space-y-4">
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground text-sm">Xirmada:</span>
                <span className="font-medium text-foreground">{selectedOrder.package}</span>
              </div>
              
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground text-sm">Lambarka aad Lacagta Ka dirtay:</span>
                <span className="font-medium text-foreground">{selectedOrder.senderPhone}</span>
              </div>
              
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground text-sm">Habka Lacag Bixinta:</span>
                <span className="font-medium text-foreground">EVC</span>
              </div>
              
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground text-sm">Lambarka aad xirmada u rabtid:</span>
                <span className="font-medium text-foreground">{selectedOrder.receiverPhone}</span>
              </div>
              
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground text-sm">Lacagta:</span>
                <span className="font-medium text-foreground">{selectedOrder.price}</span>
              </div>
              
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground text-sm">Lacagta aad Dirtay:</span>
                <span className="font-medium text-foreground">$0.0</span>
              </div>
              
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground text-sm">Xaalada Lacag bixinta:</span>
                <span className={`px-3 py-1 rounded-full text-xs font-medium ${
                  selectedOrder.delivery_status === 'delivered' ? 'bg-accent/20 text-accent-foreground' : 
                  selectedOrder.delivery_status === 'pending' || selectedOrder.delivery_status === 'processing' ? 'bg-orange/15 text-orange' : 
                  'bg-destructive/15 text-destructive'
                }`}>
                  {selectedOrder.delivery_status === 'delivered' ? 'Delivered' : 
                   selectedOrder.delivery_status === 'pending' || selectedOrder.delivery_status === 'processing' ? 'Pending' : 'Failed'}
                </span>
              </div>
              
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground text-sm">Tariikhda Dalabka:</span>
                <span className="font-medium text-foreground">{selectedOrder.dateTime}</span>
              </div>
              
              {selectedOrder.payment_source && (
                <div className="flex justify-between items-center">
                  <span className="text-muted-foreground text-sm">Nooca Dalabka:</span>
                  <span className={`px-3 py-1 rounded-full text-xs font-medium ${
                    selectedOrder.payment_source === 'ussd_online' ? 'bg-blue-100 text-blue-700' :
                    selectedOrder.payment_source === 'sms_offline' ? 'bg-orange-100 text-orange-700' :
                    selectedOrder.payment_source === 'auto_topup' ? 'bg-cyan-100 text-cyan-700' :
                    selectedOrder.payment_source === 'manual' ? 'bg-purple-100 text-purple-700' :
                    'bg-gray-100 text-gray-600'
                  }`}>
                    {selectedOrder.payment_source === 'ussd_online' ? 'Online' :
                     selectedOrder.payment_source === 'sms_offline' ? 'Offline (SMS)' :
                     selectedOrder.payment_source === 'auto_topup' ? 'Auto Top-Up' :
                     selectedOrder.payment_source === 'manual' ? 'Manual' :
                     selectedOrder.payment_source}
                  </span>
                </div>
              )}
              
              <div className="flex justify-between items-center pt-2 border-t">
                <span className="text-muted-foreground text-sm">Status:</span>
                <span className={`px-3 py-1 rounded-full text-xs font-medium ${
                  selectedOrder.delivery_status === 'delivered' ? 'bg-accent/20 text-accent-foreground' : 
                  selectedOrder.delivery_status === 'pending' || selectedOrder.delivery_status === 'processing' ? 'bg-orange/15 text-orange' : 
                  'bg-destructive/15 text-destructive'
                }`}>
                  {selectedOrder.delivery_status === 'delivered' ? 'Delivered' : 
                   selectedOrder.delivery_status === 'pending' || selectedOrder.delivery_status === 'processing' ? 'Pending' : 'Failed'}
                </span>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="flex gap-3 mt-6">
              <Button 
                onClick={async () => {
                  try {
                    toast({
                      title: 'Preparing...',
                      description: 'Creating invoice image',
                    });

                    const imageBlob = await getInvoiceBlob(selectedOrder);
                    const url = URL.createObjectURL(imageBlob);
                    
                    // Check if on mobile and WhatsApp is available
                    if (navigator.share) {
                      const file = new File([imageBlob], `invoice-${selectedOrder.transactionId}.jpg`, { type: 'image/jpeg' });
                      await navigator.share({
                        title: 'Invoice - ' + selectedOrder.package,
                        text: `Invoice for ${selectedOrder.package} - ${selectedOrder.price}`,
                        files: [file]
                      });
                    } else {
                      // Fallback: Create WhatsApp URL with text
                      const whatsappText = `Invoice - ${selectedOrder.package}%0A%0ATransaction ID: ${selectedOrder.transactionId}%0AProvider: ${selectedOrder.provider}%0AAmount: ${selectedOrder.price}%0APhone: ${selectedOrder.receiverPhone}%0ADate: ${selectedOrder.dateTime}`;
                      window.open(`https://wa.me/?text=${whatsappText}`, '_blank');
                      
                      toast({
                        title: 'Note',
                        description: 'Image sharing not supported on this device. Text sent instead.',
                      });
                    }
                    
                    URL.revokeObjectURL(url);
                  } catch (error) {
                    console.error('Error sharing:', error);
                    toast({
                      title: 'Error',
                      description: 'Failed to share invoice',
                      variant: 'destructive',
                    });
                  }
                }}
                className="flex-1 bg-blue-500 hover:bg-blue-600 text-white"
              >
                Share WhatsApp
              </Button>
              
              <Button 
                onClick={async () => {
                  try {
                    toast({
                      title: 'Waa la sameynayaa...',
                      description: 'Sawirka invoice-ka ayaa la keydinayaa',
                    });

                    const imageBlob = await getInvoiceBlob(selectedOrder);
                    const fileName = `invoice-${selectedOrder.transactionId}.jpg`;

                    const isNativeApp = Capacitor.isNativePlatform();
                    if (isNativeApp) {
                      const androidVersionMatch = navigator.userAgent.match(/Android\s(\d+)/i);
                      const androidVersion = androidVersionMatch ? parseInt(androidVersionMatch[1], 10) : 0;

                      await Filesystem.requestPermissions().catch(() => null);

                      const base64String = await new Promise<string>((resolve, reject) => {
                        const reader = new FileReader();
                        reader.onloadend = () => {
                          const result = reader.result as string;
                          if (!result || !result.includes(',')) {
                            reject(new Error('Failed to convert image to base64'));
                            return;
                          }
                          resolve(result.split(',')[1]);
                        };
                        reader.onerror = () => reject(new Error('Failed to read image blob'));
                        reader.readAsDataURL(imageBlob);
                      });

                      const useLegacyExternalStorage = androidVersion > 0 && androidVersion <= 9;

                      if (useLegacyExternalStorage) {
                        await Filesystem.writeFile({
                          path: `Pictures/AlIslaamInvoices/${fileName}`,
                          data: base64String,
                          directory: Directory.ExternalStorage,
                          recursive: true,
                        });
                        toast({
                          title: 'Waa la keydiyay! ✅',
                          description: 'Gallery > Pictures > AlIslaamInvoices',
                        });
                      } else {
                        await Filesystem.mkdir({
                          path: 'AlIslaamInvoices',
                          directory: Directory.Documents,
                          recursive: true,
                        }).catch(() => null);

                        await Filesystem.writeFile({
                          path: `AlIslaamInvoices/${fileName}`,
                          data: base64String,
                          directory: Directory.Documents,
                          recursive: true,
                        });

                        toast({
                          title: 'Waa la keydiyay! ✅',
                          description: `Documents/AlIslaamInvoices/${fileName}`,
                        });
                      }
                    } else {
                      // Website browser - use native download
                      await downloadBlobInBrowser(imageBlob, fileName);

                      toast({
                        title: 'Waa la keydiyay! ✅',
                        description: 'Invoice-ka waa lagu keydiyay Downloads folder-ka',
                      });
                    }

                  } catch (error) {
                    console.error('Error:', error);
                    toast({
                      title: 'Khalad!',
                      description: 'Sawirka lama keydin karin. Fadlan isku day mar kale.',
                      variant: 'destructive',
                    });
                  }
                }}
                className="flex-1 bg-green-500 hover:bg-green-600 text-white"
              >
                Save Invoice
              </Button>
            </div>

            {/* Reorder Button */}
            <Button
              onClick={() => handleReorder(selectedOrder)}
              disabled={reorderLoading}
              className="w-full mt-3 bg-primary hover:bg-primary/90 text-white"
            >
              {reorderLoading ? 'Fadlan sug...' : '🔄 Dib u dalbo'}
            </Button>

          </div>
        </div>}

      {/* Fix Failed Order Modal */}
      {fixOrder && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-card rounded-2xl p-6 w-full max-w-sm border border-border">
            <h2 className="text-lg font-semibold mb-1 text-foreground">Badal lambarka oo dib u dir</h2>
            <p className="text-xs text-muted-foreground mb-4">Geli lambarka aad rabto in xirmada loo diro.</p>

            <label className="text-xs font-medium text-foreground">Lambarka</label>
            <input
              type="tel"
              inputMode="numeric"
              value={fixPhone}
              onChange={(e) => setFixPhone(e.target.value.replace(/\D/g, '').slice(0, 12))}
              placeholder="61XXXXXXX"
              className="mt-1 w-full px-3 py-2.5 rounded-lg border border-input bg-background text-foreground text-base outline-none focus:ring-2 focus:ring-primary/30"
              autoFocus
            />

            {fixOtpPhone && (
              <div className="mt-3">
                <label className="text-xs font-medium text-foreground">Code-ka SMS</label>
                <input type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
                  value={fixOtp} onChange={e => setFixOtp(e.target.value.replace(/\D/g, '').slice(0,6))}
                  className="mt-1 w-full px-3 py-2.5 rounded-lg border border-input bg-background text-foreground text-base outline-none focus:ring-2 focus:ring-primary/30" />
                <button type="button" className="mt-2 text-xs text-muted-foreground" disabled={fixSubmitting}
                  onClick={async () => {
                    if (Date.now() - fixOtpSentAt < 60000) {
                      toast({ title:'Fadlan sug',description:'Code cusub codso 60 ilbiriqsi kadib.' });
                      return;
                    }
                    setFixSubmitting(true);
                    try {
                      const { error } = await supabase.auth.signInWithOtp({ phone: fixOtpPhone });
                      if (error) throw error;
                      setFixOtpSentAt(Date.now()); setFixOtp('');
                      toast({ title:'Code cusub ayaa laguu diray' });
                    } catch {
                      toast({ title:'Khalad',description:'SMS-ka lama diri karin.',variant:'destructive' });
                    } finally { setFixSubmitting(false); }
                  }}>Code cusub soo codso</button>
              </div>
            )}
            <div className="flex gap-2 mt-5">
              <Button
                variant="outline"
                className="flex-1"
                onClick={() => { setFixOrder(null); setFixPhone(''); setFixOtp(''); setFixOtpPhone(''); }}
                disabled={fixSubmitting}
              >
                Jooji
              </Button>
              <Button
                className="flex-1 bg-orange-500 hover:bg-orange-600 text-white"
                onClick={submitFix}
                disabled={fixSubmitting}
              >
                {fixSubmitting ? 'Waa la dirayaa...' : 'OK, Dib u Dir'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Bottom Navigation */}
      <BottomNavigation />
    </div>;

};
export default OrderHistory;
