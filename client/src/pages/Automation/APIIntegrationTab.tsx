import { useState, useEffect } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import { Loader2, Check, X, Phone, Instagram, Zap, QrCode, Send, FileText, Wifi, AlertTriangle, Shield, RefreshCw, Plus, Info, WifiOff, Link2 } from "lucide-react";
import QrCodeModal from "@/components/QrCodeModal";

interface APIIntegrationTabProps {
  darkMode?: boolean;
}

export function APIIntegrationTab({ darkMode }: APIIntegrationTabProps) {
  const [activeTab, setActiveTab] = useState<"config" | "templates" | "webhook" | "quality">("config");

  // WhatsApp Business API fields
  const [whatsappToken, setWhatsappToken] = useState("");
  const [whatsappPhoneId, setWhatsappPhoneId] = useState("");
  const [whatsappWebhook, setWhatsappWebhook] = useState("");
  const [whatsappVerifyToken, setWhatsappVerifyToken] = useState("");
  const [whatsappAppSecret, setWhatsappAppSecret] = useState("");
  const [whatsappBusinessAccountId, setWhatsappBusinessAccountId] = useState("");

  // Instagram fields
  const [instagramToken, setInstagramToken] = useState("");
  const [instagramAccountId, setInstagramAccountId] = useState("");
  const [instagramWebhook, setInstagramWebhook] = useState("");
  const [instagramVerifyToken, setInstagramVerifyToken] = useState("");
  const [instagramAppSecret, setInstagramAppSecret] = useState("");

  // Evolution API fields
  const [evolutionApiUrl, setEvolutionApiUrl] = useState("");
  const [evolutionApiKey, setEvolutionApiKey] = useState("");
  const [evolutionInstanceName, setEvolutionInstanceName] = useState("");
  const [showQrModal, setShowQrModal] = useState(false);

  // Telegram fields
  const [telegramBotToken, setTelegramBotToken] = useState("");
  const [telegramWebhook, setTelegramWebhook] = useState("");

  // Template fields
  const [templateName, setTemplateName] = useState("");
  const [templateCategory, setTemplateCategory] = useState<"MARKETING" | "UTILITY" | "AUTHENTICATION">("UTILITY");
  const [templateLanguage, setTemplateLanguage] = useState("pt_BR");
  const [templateHeaderType, setTemplateHeaderType] = useState<"NONE" | "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT" | "LOCATION">("NONE");
  const [templateHeaderText, setTemplateHeaderText] = useState("");
  const [templateBody, setTemplateBody] = useState("");
  const [templateFooter, setTemplateFooter] = useState("");
  const [templateButtons, setTemplateButtons] = useState<Array<{type: string, text: string, url?: string, phone?: string}>>([]);

  const utils = trpc.useUtils();

  // ==================== CONFIG TABS - LOAD EXISTING CONFIGS ====================
  const { data: whatsappConfig, isLoading: loadingWhatsapp } = trpc.apiConfig.get.useQuery({ integrationType: "whatsapp_business" });
  const { data: instagramConfig, isLoading: loadingInstagram } = trpc.apiConfig.get.useQuery({ integrationType: "instagram_graph" });
  const { data: evolutionConfig, isLoading: loadingEvolution } = trpc.apiConfig.get.useQuery({ integrationType: "evolution_api" });
  const { data: telegramConfig, isLoading: loadingTelegram } = trpc.apiConfig.get.useQuery({ integrationType: "telegram" });

  // ==================== MUTATIONS ====================
  const saveWhatsapp = trpc.apiConfig.save.useMutation({
    onSuccess: () => { toast.success("WhatsApp salvo!"); utils.apiConfig.get.invalidate({ integrationType: "whatsapp_business" }); },
    onError: e => toast.error(`Erro: ${e.message}`),
  });

  const saveInstagram = trpc.apiConfig.save.useMutation({
    onSuccess: () => { toast.success("Instagram salvo!"); utils.apiConfig.get.invalidate({ integrationType: "instagram_graph" }); },
    onError: e => toast.error(`Erro: ${e.message}`),
  });

  const saveEvolution = trpc.apiConfig.save.useMutation({
    onSuccess: () => { toast.success("Evolution salvo!"); utils.apiConfig.get.invalidate({ integrationType: "evolution_api" }); },
    onError: e => toast.error(`Erro: ${e.message}`),
  });

  const saveTelegram = trpc.apiConfig.save.useMutation({
    onSuccess: () => { toast.success("Telegram salvo!"); utils.apiConfig.get.invalidate({ integrationType: "telegram" }); },
    onError: e => toast.error(`Erro: ${e.message}`),
  });

  const testWhatsapp = trpc.apiConfig.test.useMutation({
    onSuccess: d => toast.success(d.message, { description: d.data ? `Número: ${d.data.phoneNumber}` : undefined }),
    onError: e => toast.error(`Erro: ${e.message}`),
  });

  const testInstagram = trpc.apiConfig.test.useMutation({
    onSuccess: d => toast.success(d.message, { description: d.data ? `@${d.data.username}` : undefined }),
    onError: e => toast.error(`Erro: ${e.message}`),
  });

  const testEvolution = trpc.apiConfig.test.useMutation({
    onSuccess: d => toast.success(d.message, { description: d.data ? `${d.data.instances} instância(s)` : undefined }),
    onError: e => toast.error(`Erro: ${e.message}`),
  });

  const testTelegram = trpc.apiConfig.test.useMutation({
    onSuccess: d => toast.success(d.message, { description: d.data ? `@${d.data.botUsername}` : undefined }),
    onError: e => toast.error(`Erro: ${e.message}`),
  });

  // ==================== INSTAGRAM SPECIFIC MUTATIONS ====================
  const registerInstagramWebhook = trpc.apiConfig.registerInstagramWebhook.useMutation({
    onSuccess: d => toast.success(d.message),
    onError: e => toast.error(`Erro: ${e.message}`),
  });

  const getInstagramAccountInfo = trpc.apiConfig.getInstagramAccountInfo.useQuery(
    { enabled: false },
    { refetchOnWindowFocus: false }
  );

  // ==================== EVOLUTION SPECIFIC MUTATIONS ====================
  const generateEvolutionPairingCode = trpc.apiConfig.generateEvolutionPairingCode.useMutation({
    onSuccess: d => toast.success(d.message, { description: d.pairingCode ? `Código: ${d.pairingCode}` : undefined }),
    onError: e => toast.error(`Erro: ${e.message}`),
  });

  const getEvolutionInstanceStatus = trpc.apiConfig.getEvolutionInstanceStatus.useQuery(
    { enabled: false },
    { refetchOnWindowFocus: false }
  );

  const disconnectEvolutionInstance = trpc.apiConfig.disconnectEvolutionInstance.useMutation({
    onSuccess: () => { toast.success("Instância desconectada!"); utils.apiConfig.getEvolutionInstanceStatus.invalidate(); },
    onError: e => toast.error(`Erro: ${e.message}`),
  });

  // ==================== TELEGRAM SPECIFIC MUTATIONS ====================
  const setTelegramWebhookMut = trpc.apiConfig.setTelegramWebhook.useMutation({
    onSuccess: d => toast.success(d.message),
    onError: e => toast.error(`Erro: ${e.message}`),
  });

  const getTelegramWebhookInfo = trpc.apiConfig.getTelegramWebhookInfo.useQuery(
    { enabled: false },
    { refetchOnWindowFocus: false }
  );

  const deleteTelegramWebhook = trpc.apiConfig.deleteTelegramWebhook.useMutation({
    onSuccess: () => { toast.success("Webhook removido!"); utils.apiConfig.getTelegramWebhookInfo.invalidate(); },
    onError: e => toast.error(`Erro: ${e.message}`),
  });

  const getTelegramBotInfo = trpc.apiConfig.getTelegramBotInfo.useQuery(
    { enabled: false },
    { refetchOnWindowFocus: false }
  );

  // ==================== META SPECIFIC MUTATIONS ====================
  const registerWebhook = trpc.apiConfig.registerWebhook.useMutation({
    onSuccess: d => toast.success(d.message),
    onError: e => toast.error(`Erro: ${e.message}`),
  });

  const getTemplates = trpc.apiConfig.getTemplates.useQuery(
    { enabled: activeTab === "templates" && !!whatsappToken && !!whatsappBusinessAccountId },
    { refetchOnWindowFocus: false }
  );

  const createTemplate = trpc.apiConfig.createTemplate.useMutation({
    onSuccess: () => { toast.success("Template criado!"); utils.apiConfig.getTemplates.invalidate(); },
    onError: e => toast.error(`Erro: ${e.message}`),
  });

  const deleteTemplate = trpc.apiConfig.deleteTemplate.useMutation({
    onSuccess: () => { toast.success("Template excluído!"); utils.apiConfig.getTemplates.invalidate(); },
    onError: e => toast.error(`Erro: ${e.message}`),
  });

  const getPhoneQuality = trpc.apiConfig.getPhoneQuality.useQuery(
    { phoneNumberId: whatsappPhoneId, enabled: activeTab === "quality" && !!whatsappToken && !!whatsappPhoneId },
    { refetchOnWindowFocus: false }
  );

  // ==================== LOAD CONFIGS INTO STATE ====================
  useEffect(() => {
    if (whatsappConfig?.config) {
      const c = whatsappConfig.config as any;
      setWhatsappToken(c.accessToken || "");
      setWhatsappPhoneId(c.phoneNumberId || "");
      setWhatsappWebhook(c.webhookUrl || "");
      setWhatsappVerifyToken(c.webhookVerifyToken || "");
      setWhatsappAppSecret(c.appSecret || "");
      setWhatsappBusinessAccountId(c.businessAccountId || "");
    }
  }, [whatsappConfig]);

  useEffect(() => {
    if (instagramConfig?.config) {
      const c = instagramConfig.config as any;
      setInstagramToken(c.accessToken || "");
      setInstagramAccountId(c.businessAccountId || "");
      setInstagramWebhook(c.webhookUrl || "");
      setInstagramVerifyToken(c.webhookVerifyToken || "");
      setInstagramAppSecret(c.appSecret || "");
    }
  }, [instagramConfig]);

  useEffect(() => {
    if (evolutionConfig?.config) {
      const c = evolutionConfig.config as any;
      setEvolutionApiUrl(c.apiUrl || "");
      setEvolutionApiKey(c.apiKey || "");
      setEvolutionInstanceName(c.instanceName || "");
    }
  }, [evolutionConfig]);

  useEffect(() => {
    if (telegramConfig?.config) {
      const c = telegramConfig.config as any;
      setTelegramBotToken(c.botToken || c.accessToken || "");
      setTelegramWebhook(c.webhookUrl || "");
    }
  }, [telegramConfig]);

  // ==================== HANDLERS ====================
  const handleSaveWhatsapp = () => {
    if (!whatsappToken || !whatsappPhoneId) return toast.error("Preencha token e Phone ID");
    saveWhatsapp.mutate({
      integrationType: "whatsapp_business",
      name: "WhatsApp Business API",
      accessToken: whatsappToken,
      phoneNumberId: whatsappPhoneId,
      businessAccountId: whatsappBusinessAccountId,
      webhookUrl: whatsappWebhook,
      webhookVerifyToken: whatsappVerifyToken,
      appSecret: whatsappAppSecret,
      isActive: true
    });
  };

  const handleTestWhatsapp = () => {
    if (!whatsappToken || !whatsappPhoneId) return toast.error("Preencha token e Phone ID");
    testWhatsapp.mutate({ integrationType: "whatsapp_business", accessToken: whatsappToken, phoneNumberId: whatsappPhoneId });
  };

  const handleRegisterWebhook = () => {
    if (!whatsappToken || !whatsappPhoneId || !whatsappWebhook || !whatsappVerifyToken) {
      return toast.error("Preencha token, Phone ID, Webhook URL e Verify Token");
    }
    registerWebhook.mutate({
      accessToken: whatsappToken,
      phoneNumberId: whatsappPhoneId,
      webhookUrl: whatsappWebhook,
      webhookVerifyToken: whatsappVerifyToken
    });
  };

  const handleSaveInstagram = () => {
    if (!instagramToken || !instagramAccountId) return toast.error("Preencha token e Account ID");
    saveInstagram.mutate({
      integrationType: "instagram_graph",
      name: "Instagram Graph API",
      accessToken: instagramToken,
      businessAccountId: instagramAccountId,
      webhookUrl: instagramWebhook,
      webhookVerifyToken: instagramVerifyToken,
      appSecret: instagramAppSecret,
      isActive: true
    });
  };

  const handleTestInstagram = () => {
    if (!instagramToken || !instagramAccountId) return toast.error("Preencha token e Account ID");
    testInstagram.mutate({ integrationType: "instagram_graph", accessToken: instagramToken, businessAccountId: instagramAccountId });
  };

  const handleSaveEvolution = () => {
    if (!evolutionApiUrl || !evolutionApiKey || !evolutionInstanceName) return toast.error("Preencha todos campos");
    saveEvolution.mutate({
      integrationType: "evolution_api",
      name: "Evolution API",
      apiUrl: evolutionApiUrl,
      apiKey: evolutionApiKey,
      instanceName: evolutionInstanceName,
      isActive: true
    });
  };

  const handleTestEvolution = () => {
    if (!evolutionApiUrl || !evolutionApiKey) return toast.error("Preencha URL e API Key");
    testEvolution.mutate({ integrationType: "evolution_api", accessToken: evolutionApiKey, apiUrl: evolutionApiUrl });
  };

  const handleOpenQrModal = () => {
    if (!evolutionApiUrl || !evolutionApiKey || !evolutionInstanceName) return toast.error("Preencha todos campos");
    setShowQrModal(true);
  };

  const handleSaveTelegram = () => {
    if (!telegramBotToken) return toast.error("Preencha Bot Token");
    saveTelegram.mutate({ integrationType: "telegram", name: "Telegram Bot", botToken: telegramBotToken, webhookUrl: telegramWebhook, isActive: true });
  };

  const handleTestTelegram = () => {
    if (!telegramBotToken) return toast.error("Preencha Bot Token");
    testTelegram.mutate({ integrationType: "telegram", accessToken: telegramBotToken });
  };

  // ==================== INSTAGRAM HANDLERS ====================
  const handleRegisterInstagramWebhook = () => {
    if (!instagramToken || !instagramAccountId || !instagramWebhook || !instagramVerifyToken) {
      return toast.error("Preencha token, Account ID, Webhook URL e Verify Token");
    }
    registerInstagramWebhook.mutate({
      accessToken: instagramToken,
      businessAccountId: instagramAccountId,
      webhookUrl: instagramWebhook,
      webhookVerifyToken: instagramVerifyToken
    });
  };

  const handleGetInstagramAccountInfo = () => {
    if (!instagramToken || !instagramAccountId) return toast.error("Preencha token e Account ID");
    getInstagramAccountInfo.refetch();
  };

  // ==================== EVOLUTION HANDLERS ====================
  const handleGenerateEvolutionPairingCode = () => {
    if (!evolutionApiUrl || !evolutionApiKey || !evolutionInstanceName) return toast.error("Preencha todos campos");
    const phone = prompt("Digite o número do WhatsApp (ex: 5511999999999):");
    if (!phone) return;
    generateEvolutionPairingCode.mutate({
      apiUrl: evolutionApiUrl,
      apiKey: evolutionApiKey,
      instanceName: evolutionInstanceName,
      phoneNumber: phone
    });
  };

  const handleGetEvolutionInstanceStatus = () => {
    if (!evolutionApiUrl || !evolutionApiKey || !evolutionInstanceName) return toast.error("Preencha todos campos");
    getEvolutionInstanceStatus.refetch();
  };

  const handleDisconnectEvolutionInstance = () => {
    if (!evolutionApiUrl || !evolutionApiKey || !evolutionInstanceName) return toast.error("Preencha todos campos");
    if (!confirm("Desconectar a instância? Isso removerá a conexão atual.")) return;
    disconnectEvolutionInstance.mutate({
      apiUrl: evolutionApiUrl,
      apiKey: evolutionApiKey,
      instanceName: evolutionInstanceName
    });
  };

  // ==================== TELEGRAM HANDLERS ====================
  const handleSetTelegramWebhook = () => {
    if (!telegramBotToken || !telegramWebhook) return toast.error("Preencha Bot Token e Webhook URL");
    setTelegramWebhookMut.mutate({
      botToken: telegramBotToken,
      webhookUrl: telegramWebhook
    });
  };

  const handleGetTelegramWebhookInfo = () => {
    if (!telegramBotToken) return toast.error("Preencha Bot Token");
    getTelegramWebhookInfo.refetch();
  };

  const handleDeleteTelegramWebhook = () => {
    if (!telegramBotToken) return toast.error("Preencha Bot Token");
    if (!confirm("Remover webhook do Telegram?")) return;
    deleteTelegramWebhook.mutate({ botToken: telegramBotToken });
  };

  const handleGetTelegramBotInfo = () => {
    if (!telegramBotToken) return toast.error("Preencha Bot Token");
    getTelegramBotInfo.refetch();
  };

  // ==================== TEMPLATE HANDLERS ====================
  const handleCreateTemplate = () => {
    if (!templateName || !templateBody) return toast.error("Nome e corpo do template são obrigatórios");
    if (!whatsappToken || !whatsappBusinessAccountId) return toast.error("Configure WhatsApp Business primeiro");

    const components = [];
    // Header
    if (templateHeaderType !== "NONE") {
      if (templateHeaderType === "TEXT" && templateHeaderText) {
        components.push({ type: "HEADER", format: "TEXT", text: templateHeaderText });
      } else if (["IMAGE", "VIDEO", "DOCUMENT"].includes(templateHeaderType)) {
        components.push({ type: "HEADER", format: templateHeaderType });
      }
    }
    // Body
    components.push({ type: "BODY", text: templateBody });
    // Footer
    if (templateFooter) {
      components.push({ type: "FOOTER", text: templateFooter });
    }
    // Buttons
    if (templateButtons.length > 0) {
      components.push({
        type: "BUTTONS",
        buttons: templateButtons.map((b, i) => ({
          type: b.type,
          text: b.text,
          ...(b.url && { url: b.url }),
          ...(b.phone && { phone_number: b.phone })
        }))
      });
    }

    createTemplate.mutate({
      accessToken: whatsappToken,
      businessAccountId: whatsappBusinessAccountId,
      name: templateName,
      category: templateCategory,
      language: templateLanguage,
      components
    });
  };

  const handleDeleteTemplate = (templateName: string) => {
    if (!confirm(`Excluir template "${templateName}"?`)) return;
    deleteTemplate.mutate({ accessToken: whatsappToken, businessAccountId: whatsappBusinessAccountId, name: templateName });
  };

  const addButton = () => {
    if (templateButtons.length >= 3) return toast.error("Máximo 3 botões");
    setTemplateButtons([...templateButtons, { type: "QUICK_REPLY", text: "" }]);
  };

  const removeButton = (index: number) => {
    setTemplateButtons(templateButtons.filter((_, i) => i !== index));
  };

  const updateButton = (index: number, field: string, value: string) => {
    setTemplateButtons(templateButtons.map((b, i) => i === index ? { ...b, [field]: value } : b));
  };

  // ==================== STYLES ====================
  const inputClass = `h-8 text-xs mt-1 ${darkMode ? "bg-gray-700 border-gray-600 text-gray-200" : ""}`;
  const labelClass = `text-xs ${darkMode ? "text-gray-400" : "text-gray-600"}`;
  const cardClass = darkMode ? "bg-gray-800 border-gray-700" : "bg-white";

  // ==================== RENDER ====================
  return (
    <>
      <div className="space-y-4">
        <div className="flex items-center gap-2">
          <Shield className="w-5 h-5 text-blue-600" />
          <h3 className={`text-lg font-semibold ${darkMode ? "text-gray-200" : "text-gray-800"}`}>
            Integrações de API
          </h3>
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
          <TabsList className="grid w-full grid-cols-4">
            <TabsTrigger value="config" className="text-xs">Configuração</TabsTrigger>
            <TabsTrigger value="templates" className="text-xs">Templates</TabsTrigger>
            <TabsTrigger value="webhook" className="text-xs">Webhook</TabsTrigger>
            <TabsTrigger value="quality" className="text-xs">Qualidade</TabsTrigger>
          </TabsList>

          {/* ============================================================
              TAB 1: CONFIGURAÇÃO (WhatsApp, Instagram, Evolution, Telegram)
          ============================================================ */}
          <TabsContent value="config" className="space-y-4 mt-4">
            {/* WhatsApp Business API */}
            <Card className={cardClass}>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-green-100 dark:bg-green-900/20 rounded-lg">
                    <Phone className="h-5 w-5 text-green-600" />
                  </div>
                  <div>
                    <CardTitle className="text-sm">WhatsApp Business API (Meta Oficial)</CardTitle>
                    <CardDescription className="text-xs">Configure token, Phone ID, Business Account ID, Webhook e App Secret</CardDescription>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {loadingWhatsapp ? (
                  <div className="text-center py-4"><Loader2 className="h-5 w-5 animate-spin mx-auto" /></div>
                ) : (
                  <>
                    <div className="space-y-1">
                      <Label className={labelClass}>Access Token *</Label>
                      <Input type="password" placeholder="EAAxxxxxxxxxx" value={whatsappToken} onChange={e => setWhatsappToken(e.target.value)} className={inputClass} />
                    </div>
                    <div className="space-y-1">
                      <Label className={labelClass}>Phone Number ID *</Label>
                      <Input placeholder="123456789012345" value={whatsappPhoneId} onChange={e => setWhatsappPhoneId(e.target.value)} className={inputClass} />
                    </div>
                    <div className="space-y-1">
                      <Label className={labelClass}>Business Account ID</Label>
                      <Input placeholder="1234567890123456" value={whatsappBusinessAccountId} onChange={e => setWhatsappBusinessAccountId(e.target.value)} className={inputClass} />
                    </div>
                    <div className="space-y-1">
                      <Label className={labelClass}>Webhook URL</Label>
                      <Input placeholder="https://seu-dominio.com/api/webhooks/whatsapp" value={whatsappWebhook} onChange={e => setWhatsappWebhook(e.target.value)} className={inputClass} />
                    </div>
                    <div className="space-y-1">
                      <Label className={labelClass}>Verify Token</Label>
                      <Input placeholder="token-de-verificacao" value={whatsappVerifyToken} onChange={e => setWhatsappVerifyToken(e.target.value)} className={inputClass} />
                    </div>
                    <div className="space-y-1">
                      <Label className={labelClass}>App Secret (para validação HMAC)</Label>
                      <Input type="password" placeholder="app-secret-do-meta" value={whatsappAppSecret} onChange={e => setWhatsappAppSecret(e.target.value)} className={inputClass} />
                    </div>
                    <div className="flex flex-wrap gap-2 pt-2">
                      <Button size="sm" onClick={handleSaveWhatsapp} disabled={saveWhatsapp.isPending} className="h-7 text-xs">
                        {saveWhatsapp.isPending ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : null} Salvar
                      </Button>
                      <Button size="sm" variant="outline" onClick={handleTestWhatsapp} disabled={testWhatsapp.isPending} className="h-7 text-xs">
                        <Check className="w-3 h-3 mr-1" /> Testar Conexão
                      </Button>
                      <Button size="sm" variant="outline" onClick={handleRegisterWebhook} disabled={registerWebhook.isPending} className="h-7 text-xs">
                        <Wifi className="w-3 h-3 mr-1" /> Registrar Webhook
                      </Button>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>

            {/* Instagram Graph API */}
            <Card className={cardClass}>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-pink-100 dark:bg-pink-900/20 rounded-lg">
                    <Instagram className="h-5 w-5 text-pink-600" />
                  </div>
                  <div>
                    <CardTitle className="text-sm">Instagram Graph API</CardTitle>
                    <CardDescription className="text-xs">Configure token e credenciais Instagram</CardDescription>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {loadingInstagram ? <div className="text-center py-4"><Loader2 className="h-5 w-5 animate-spin" /></div> : (
                  <>
                    <div className="space-y-1">
                      <Label className={labelClass}>Access Token *</Label>
                      <Input type="password" placeholder="EAAxxxxxxxxxx" value={instagramToken} onChange={e => setInstagramToken(e.target.value)} className={inputClass} />
                    </div>
                    <div className="space-y-1">
                      <Label className={labelClass}>Business Account ID *</Label>
                      <Input placeholder="17841400000000000" value={instagramAccountId} onChange={e => setInstagramAccountId(e.target.value)} className={inputClass} />
                    </div>
                    <div className="space-y-1">
                      <Label className={labelClass}>Webhook URL</Label>
                      <Input placeholder="/api/webhooks/instagram" value={instagramWebhook} onChange={e => setInstagramWebhook(e.target.value)} className={inputClass} />
                    </div>
                    <div className="space-y-1">
                      <Label className={labelClass}>Verify Token</Label>
                      <Input placeholder="token-de-verificacao" value={instagramVerifyToken} onChange={e => setInstagramVerifyToken(e.target.value)} className={inputClass} />
                    </div>
                    <div className="space-y-1">
                      <Label className={labelClass}>App Secret</Label>
                      <Input type="password" placeholder="app-secret" value={instagramAppSecret} onChange={e => setInstagramAppSecret(e.target.value)} className={inputClass} />
                    </div>
                    <div className="flex flex-wrap gap-2 pt-2">
                      <Button size="sm" onClick={handleSaveInstagram} disabled={saveInstagram.isPending} className="h-7 text-xs">
                        {saveInstagram.isPending ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : null} Salvar
                      </Button>
                      <Button size="sm" variant="outline" onClick={handleTestInstagram} disabled={testInstagram.isPending} className="h-7 text-xs">
                        Testar
                      </Button>
                      <Button size="sm" variant="outline" onClick={handleRegisterInstagramWebhook} disabled={registerInstagramWebhook.isPending} className="h-7 text-xs">
                        <Wifi className="w-3 h-3 mr-1" /> Registrar Webhook
                      </Button>
                      <Button size="sm" variant="outline" onClick={handleGetInstagramAccountInfo} disabled={getInstagramAccountInfo.isFetching} className="h-7 text-xs">
                        <Info className="w-3 h-3 mr-1" /> Info Conta
                      </Button>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>

            {/* Evolution API */}
            <Card className={cardClass}>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-blue-100 dark:bg-blue-900/20 rounded-lg">
                    <Zap className="h-5 w-5 text-blue-600" />
                  </div>
                  <div>
                    <CardTitle className="text-sm">Evolution API (Legado)</CardTitle>
                    <CardDescription className="text-xs">Configure URL e API Key para WhatsApp via Evolution</CardDescription>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {loadingEvolution ? <div className="text-center py-4"><Loader2 className="h-5 w-5 animate-spin" /></div> : (
                  <>
                    <div className="space-y-1">
                      <Label className={labelClass}>API URL *</Label>
                      <Input placeholder="https://api.evolution.com.br" value={evolutionApiUrl} onChange={e => setEvolutionApiUrl(e.target.value)} className={inputClass} />
                    </div>
                    <div className="space-y-1">
                      <Label className={labelClass}>API Key *</Label>
                      <Input type="password" placeholder="sua-api-key" value={evolutionApiKey} onChange={e => setEvolutionApiKey(e.target.value)} className={inputClass} />
                    </div>
                    <div className="space-y-1">
                      <Label className={labelClass}>Instance Name *</Label>
                      <Input placeholder="main" value={evolutionInstanceName} onChange={e => setEvolutionInstanceName(e.target.value)} className={inputClass} />
                    </div>
                    <div className="flex flex-wrap gap-2 pt-2">
                      <Button size="sm" onClick={handleSaveEvolution} disabled={saveEvolution.isPending} className="h-7 text-xs">
                        {saveEvolution.isPending ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : null} Salvar
                      </Button>
                      <Button size="sm" variant="outline" onClick={handleTestEvolution} disabled={testEvolution.isPending} className="h-7 text-xs">
                        Testar
                      </Button>
                      <Button size="sm" variant="outline" onClick={handleOpenQrModal} disabled={!evolutionApiUrl || !evolutionApiKey || !evolutionInstanceName} className="h-7 text-xs">
                        <QrCode className="w-3 h-3 mr-1" /> QR Code
                      </Button>
                      <Button size="sm" variant="outline" onClick={handleGenerateEvolutionPairingCode} disabled={generateEvolutionPairingCode.isPending} className="h-7 text-xs">
                        <Link2 className="w-3 h-3 mr-1" /> Pairing Code
                      </Button>
                      <Button size="sm" variant="outline" onClick={handleGetEvolutionInstanceStatus} disabled={getEvolutionInstanceStatus.isFetching} className="h-7 text-xs">
                        <Info className="w-3 h-3 mr-1" /> Status
                      </Button>
                      <Button size="sm" variant="outline" onClick={handleDisconnectEvolutionInstance} disabled={disconnectEvolutionInstance.isPending} className="h-7 text-xs text-red-600 border-red-300">
                        <WifiOff className="w-3 h-3 mr-1" /> Desconectar
                      </Button>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>

            {/* Telegram */}
            <Card className={cardClass}>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-sky-100 dark:bg-sky-900/20 rounded-lg">
                    <Send className="h-5 w-5 text-sky-600" />
                  </div>
                  <div>
                    <CardTitle className="text-sm">Telegram Bot</CardTitle>
                    <CardDescription className="text-xs">Configure token do bot Telegram</CardDescription>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {loadingTelegram ? <div className="text-center py-4"><Loader2 className="h-5 w-5 animate-spin" /></div> : (
                  <>
                    <div className="space-y-1">
                      <Label className={labelClass}>Bot Token *</Label>
                      <Input type="password" placeholder="123456789:ABCdef..." value={telegramBotToken} onChange={e => setTelegramBotToken(e.target.value)} className={inputClass} />
                    </div>
                    <div className="space-y-1">
                      <Label className={labelClass}>Webhook URL (opcional)</Label>
                      <Input placeholder="/api/webhooks/telegram" value={telegramWebhook} onChange={e => setTelegramWebhook(e.target.value)} className={inputClass} />
                    </div>
                    <div className="flex flex-wrap gap-2 pt-2">
                      <Button size="sm" onClick={handleSaveTelegram} disabled={saveTelegram.isPending} className="h-7 text-xs">
                        {saveTelegram.isPending ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : null} Salvar
                      </Button>
                      <Button size="sm" variant="outline" onClick={handleTestTelegram} disabled={testTelegram.isPending} className="h-7 text-xs">
                        Testar
                      </Button>
                      <Button size="sm" variant="outline" onClick={handleSetTelegramWebhook} disabled={setTelegramWebhookMut.isPending} className="h-7 text-xs">
                        <Wifi className="w-3 h-3 mr-1" /> Configurar Webhook
                      </Button>
                      <Button size="sm" variant="outline" onClick={handleGetTelegramWebhookInfo} disabled={getTelegramWebhookInfo.isFetching} className="h-7 text-xs">
                        <Info className="w-3 h-3 mr-1" /> Info Webhook
                      </Button>
                      <Button size="sm" variant="outline" onClick={handleDeleteTelegramWebhook} disabled={deleteTelegramWebhook.isPending} className="h-7 text-xs text-red-600 border-red-300">
                        <Link2 className="w-3 h-3 mr-1" /> Remover Webhook
                      </Button>
                      <Button size="sm" variant="outline" onClick={handleGetTelegramBotInfo} disabled={getTelegramBotInfo.isFetching} className="h-7 text-xs">
                        <Info className="w-3 h-3 mr-1" /> Info Bot
                      </Button>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>

            <QrCodeModal open={showQrModal} onOpenChange={setShowQrModal} apiUrl={evolutionApiUrl} apiKey={evolutionApiKey} instanceName={evolutionInstanceName} />
          </TabsContent>

          {/* ============================================================
              TAB 2: TEMPLATES (WhatsApp Business API)
          ============================================================ */}
          <TabsContent value="templates" className="space-y-4 mt-4">
            <Card className={cardClass}>
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="p-2 bg-purple-100 dark:bg-purple-900/20 rounded-lg">
                      <FileText className="h-5 w-5 text-purple-600" />
                    </div>
                    <div>
                      <CardTitle className="text-sm">Templates de Mensagem (Meta)</CardTitle>
                      <CardDescription className="text-xs">Gerencie templates aprovados para envio fora da janela de 24h</CardDescription>
                    </div>
                  </div>
                  <Badge variant={whatsappConfig?.config ? "default" : "secondary"} className="text-xs">
                    {whatsappConfig?.config ? "WhatsApp Configurado" : "Configure WhatsApp primeiro"}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {/* Create Template Form */}
                <div className="space-y-3 p-4 border rounded-lg" style={{ background: darkMode ? "#1e1e1e" : "#f9fafb" }}>
                  <h4 className="text-sm font-medium mb-3">Criar Novo Template</h4>
                  <div className="space-y-1">
                    <Label className={labelClass}>Nome do Template * (snake_case, ex: confirmacao_pedido)</Label>
                    <Input placeholder="meu_template" value={templateName} onChange={e => setTemplateName(e.target.value.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, ''))} className={inputClass} maxLength={512} />
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div className="space-y-1">
                      <Label className={labelClass}>Categoria *</Label>
                      <select value={templateCategory} onChange={e => setTemplateCategory(e.target.value as any)} className={`h-8 text-xs ${inputClass} appearance-none`}>
                        <option value="UTILITY">Utility (Transacional)</option>
                        <option value="MARKETING">Marketing (Promocional)</option>
                        <option value="AUTHENTICATION">Authentication (Código/OTP)</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <Label className={labelClass}>Idioma</Label>
                      <Input placeholder="pt_BR" value={templateLanguage} onChange={e => setTemplateLanguage(e.target.value)} className={inputClass} />
                    </div>
                    <div className="space-y-1">
                      <Label className={labelClass}>Tipo Header</Label>
                      <select value={templateHeaderType} onChange={e => setTemplateHeaderType(e.target.value as any)} className={`h-8 text-xs ${inputClass} appearance-none`}>
                        <option value="NONE">Sem Header</option>
                        <option value="TEXT">Texto</option>
                        <option value="IMAGE">Imagem</option>
                        <option value="VIDEO">Vídeo</option>
                        <option value="DOCUMENT">Documento</option>
                        <option value="LOCATION">Localização</option>
                      </select>
                    </div>
                  </div>
                  {templateHeaderType === "TEXT" && (
                    <div className="space-y-1">
                      <Label className={labelClass}>Texto do Header (máx 60 chars, pode usar {`{{1}}`})</Label>
                      <Input placeholder={"Confirma\u00E7\u00E3o de Pedido {`{{1}}`"} value={templateHeaderText} onChange={e => setTemplateHeaderText(e.target.value)} className={inputClass} maxLength={60} />
                    </div>
                  )}
                  <div className="space-y-1">
                    <Label className={labelClass}>Corpo da Mensagem * (pode usar {`{{1}}`}, {`{{2}}`}, etc.)</Label>
                    <textarea
                      rows={4}
                      placeholder={"Ol\u00E1 {`{{1}}`}, seu pedido {`{{2}}`} foi confirmado!"}
                      value={templateBody}
                      onChange={e => setTemplateBody(e.target.value)}
                      className={`w-full p-2 text-xs rounded border ${darkMode ? "bg-gray-700 border-gray-600 text-gray-200" : "bg-white border-gray-300"} resize-none`}
                      maxLength={1024}
                    />
                    <p className="text-xs text-gray-500">Use {`{{1}}`}, {`{{2}}`} para vari\u00E1veis. Ex: "Ol\u00E1 {`{{1}}`}, seu c\u00F3digo \u00E9 {`{{2}}`}"</p>
                  </div>
                  <div className="space-y-1">
                    <Label className={labelClass}>Rodapé (opcional, máx 60 chars)</Label>
                    <Input placeholder="Farmácia Francis - Atendimento 24h" value={templateFooter} onChange={e => setTemplateFooter(e.target.value)} className={inputClass} maxLength={60} />
                  </div>
                  <div className="space-y-1">
                    <Label className={labelClass}>Botões (máx 3)</Label>
                    <div className="space-y-2">
                      {templateButtons.map((btn, idx) => (
                        <div key={idx} className="flex gap-2">
                          <select value={btn.type} onChange={e => updateButton(idx, "type", e.target.value)} className={`h-8 text-xs ${inputClass} appearance-none w-32`}>
                            <option value="QUICK_REPLY">Resposta Rápida</option>
                            <option value="URL">Link (URL)</option>
                            <option value="PHONE_NUMBER">Telefone</option>
                            <option value="COPY_CODE">Copiar Código</option>
                          </select>
                          <Input
                            placeholder={btn.type === "URL" ? "https://exemplo.com" : btn.type === "PHONE_NUMBER" ? "+5511999999999" : "Texto do botão"}
                            value={btn.text}
                            onChange={e => updateButton(idx, "text", e.target.value)}
                            className={`flex-1 ${inputClass}`}
                          />
                          {btn.type === "URL" && (
                            <Input
                              placeholder="URL completa (opcional para dynamic)"
                              value={btn.url || ""}
                              onChange={e => updateButton(idx, "url", e.target.value)}
                              className={`${inputClass} w-48`}
                            />
                          )}
                          {btn.type === "PHONE_NUMBER" && (
                            <Input
                              placeholder="Telefone"
                              value={btn.phone || ""}
                              onChange={e => updateButton(idx, "phone", e.target.value)}
                              className={`${inputClass} w-48`}
                            />
                          )}
                          <Button variant="ghost" size="icon" className="h-7 text-red-500" onClick={() => removeButton(idx)}>
                            <X className="w-4 h-4" />
                          </Button>
                        </div>
                      ))}
                      {templateButtons.length < 3 && (
                        <Button variant="outline" size="sm" onClick={addButton} className="h-7 text-xs">
                          <Plus className="w-3 h-3 mr-1" /> Adicionar Botão
                        </Button>
                      )}
                    </div>
                  </div>
                  <Button onClick={handleCreateTemplate} disabled={createTemplate.isPending || !whatsappToken || !whatsappBusinessAccountId} className="w-full h-8">
                    {createTemplate.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null}
                    {createTemplate.isPending ? "Criando..." : "Criar Template"}
                  </Button>
                </div>

                {/* Templates List */}
                <div>
                  <h4 className="text-sm font-medium mb-3">Templates Cadastrados</h4>
                  {getTemplates.isLoading ? (
                    <div className="text-center py-8"><Loader2 className="h-6 w-6 animate-spin mx-auto" /></div>
                  ) : getTemplates.error ? (
                    <div className="text-center py-4 text-red-500 text-sm">Erro ao carregar: {(getTemplates.error as any).message}</div>
                  ) : getTemplates.data?.length === 0 ? (
                    <div className="text-center py-8 text-gray-500">Nenhum template encontrado. Crie seu primeiro template acima.</div>
                  ) : (
                    <div className="space-y-2">
                      {getTemplates.data?.map((template: any) => (
                        <div key={template.name} className="flex items-center justify-between p-3 border rounded-lg" style={{ background: darkMode ? "#1e1e1e" : "#f9fafb" }}>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-mono text-sm font-medium truncate">{template.name}</span>
                              <Badge variant="outline" className="text-xs capitalize">{template.category?.toLowerCase()}</Badge>
                              <Badge variant={template.status === "APPROVED" ? "default" : template.status === "PENDING" ? "secondary" : "destructive"} className="text-xs">
                                {template.status}
                              </Badge>
                              <Badge variant="outline" className="text-xs">{template.language}</Badge>
                            </div>
                            <p className="text-xs text-gray-500 mt-1 truncate">{template.components?.find((c: any) => c.type === "BODY")?.text || "Sem corpo"}</p>
                          </div>
                          <div className="flex items-center gap-2 ml-4">
                            <Button variant="ghost" size="icon" className="h-6 w-6 text-red-500" onClick={() => handleDeleteTemplate(template.name)} title="Excluir">
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          {/* ============================================================
              TAB 3: WEBHOOK STATUS
          ============================================================ */}
          <TabsContent value="webhook" className="space-y-4 mt-4">
            <Card className={cardClass}>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-orange-100 dark:bg-orange-900/20 rounded-lg">
                    <Wifi className="h-5 w-5 text-orange-600" />
                  </div>
                  <div>
                    <CardTitle className="text-sm">Status do Webhook (Meta)</CardTitle>
                    <CardDescription className="text-xs">Verifique se o webhook está registrado e recebendo eventos</CardDescription>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-3 p-4 border rounded-lg" style={{ background: darkMode ? "#1e1e1e" : "#f9fafb" }}>
                    <h4 className="font-medium flex items-center gap-2">
                      <Wifi className="w-4 h-4" /> WhatsApp Business Webhook
                    </h4>
                    <div className="space-y-2 text-sm">
                      <div className="flex justify-between">
                        <span className="text-gray-500">Endpoint</span>
                        <code className="text-xs">{whatsappWebhook || "Não configurado"}</code>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-500">Verify Token</span>
                        <span className="font-mono text-xs">{whatsappVerifyToken ? "Configurado" : "Não configurado"}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-500">App Secret</span>
                        <span className="font-mono text-xs">{whatsappAppSecret ? "Configurado (HMAC ativo)" : "Não configurado"}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-500">Eventos esperados</span>
                        <span className="text-xs">messages, statuses, contacts</span>
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleRegisterWebhook}
                      disabled={registerWebhook.isPending || !whatsappToken || !whatsappPhoneId || !whatsappWebhook || !whatsappVerifyToken}
                      className="w-full"
                    >
                      {registerWebhook.isPending ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : null}
                      Registrar/Atualizar Webhook na Meta
                    </Button>
                  </div>

                  <div className="space-y-3 p-4 border rounded-lg" style={{ background: darkMode ? "#1e1e1e" : "#f9fafb" }}>
                    <h4 className="font-medium flex items-center gap-2">
                      <Instagram className="w-4 h-4" /> Instagram Webhook
                    </h4>
                    <div className="space-y-2 text-sm">
                      <div className="flex justify-between">
                        <span className="text-gray-500">Endpoint</span>
                        <code className="text-xs">{instagramWebhook || "Não configurado"}</code>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-500">Verify Token</span>
                        <span className="font-mono text-xs">{instagramVerifyToken ? "Configurado" : "Não configurado"}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-500">App Secret</span>
                        <span className="font-mono text-xs">{instagramAppSecret ? "Configurado" : "Não configurado"}</span>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-3 p-4 border rounded-lg" style={{ background: darkMode ? "#1e1e1e" : "#f9fafb" }}>
                    <h4 className="font-medium flex items-center gap-2">
                      <Zap className="w-4 h-4" /> Evolution API Webhook
                    </h4>
                    <div className="space-y-2 text-sm">
                      <div className="flex justify-between">
                        <span className="text-gray-500">Endpoint</span>
                        <code className="text-xs">/api/webhooks/evolution</code>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-500">Auto-reafirmação</span>
                        <Badge variant="default" className="text-xs">Ativa (a cada 10 min)</Badge>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-500">Eventos</span>
                        <span className="text-xs">MESSAGES_UPSERT, CONNECTION_UPDATE, QRCODE_UPDATED, etc.</span>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-3 p-4 border rounded-lg" style={{ background: darkMode ? "#1e1e1e" : "#f9fafb" }}>
                    <h4 className="font-medium flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4" /> Testes Manuais
                    </h4>
                    <div className="space-y-2 text-sm">
                      <p className="text-gray-600 dark:text-gray-400">Use curl para testar:</p>
                      <pre className="text-xs p-2 rounded overflow-x-auto" style={{ background: darkMode ? "#0d0d0d" : "#f1f1f1" }}>
{`# Testar verificação (GET)
curl "https://seu-dominio.com/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=SEU_TOKEN&hub.challenge=12345"

# Simular mensagem (POST)
curl -X POST https://seu-dominio.com/api/webhooks/whatsapp \\
  -H "Content-Type: application/json" \\
  -H "X-Hub-Signature-256: sha256=..." \\
  -d '{"object":"whatsapp_business_account","entry":[{"id":"...","changes":[{"value":{"messaging_product":"whatsapp","metadata":{"display_phone_number":"...","phone_number_id":"..."},"contacts":[{"profile":{"name":"Teste"},"wa_id":"5511999999999"}],"messages":[{"from":"5511999999999","id":"wamid.xxx","timestamp":"...","text":{"body":"Oi"},"type":"text"}]}]}]}`}
                      </pre>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          {/* ============================================================
              TAB 4: QUALIDADE DO NÚMERO
          ============================================================ */}
          <TabsContent value="quality" className="space-y-4 mt-4">
            <Card className={cardClass}>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-emerald-100 dark:bg-emerald-900/20 rounded-lg">
                    <Shield className="h-5 w-5 text-emerald-600" />
                  </div>
                  <div>
                    <CardTitle className="text-sm">Qualidade do Número (Phone Quality)</CardTitle>
                    <CardDescription className="text-xs">Monitor de reputação do número WhatsApp (Meta)</CardDescription>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {getPhoneQuality.isLoading ? (
                  <div className="text-center py-8"><Loader2 className="h-6 w-6 animate-spin mx-auto" /></div>
                ) : getPhoneQuality.error ? (
                  <div className="text-center py-4 text-red-500 text-sm">
                    Erro ao carregar qualidade: {(getPhoneQuality.error as any).message}
                    <br />
                    <span className="text-xs">Verifique se Access Token e Phone ID estão configurados.</span>
                  </div>
                ) : getPhoneQuality.data ? (
                  <>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      <div className="p-4 border rounded-lg text-center" style={{ background: darkMode ? "#1e1e1e" : "#f9fafb" }}>
                        <div className={`text-3xl font-bold ${getPhoneQuality.data.qualityRating === "GREEN" ? "text-green-600" : getPhoneQuality.data.qualityRating === "YELLOW" ? "text-yellow-600" : "text-red-600"}`}>
                          {getPhoneQuality.data.qualityRating}
                        </div>
                        <div className="text-sm text-gray-500 mt-1">Qualidade Atual</div>
                      </div>
                      <div className="p-4 border rounded-lg text-center" style={{ background: darkMode ? "#1e1e1e" : "#f9fafb" }}>
                        <div className="text-3xl font-bold text-blue-600">
                          {getPhoneQuality.data.displayPhoneNumber || "N/A"}
                        </div>
                        <div className="text-sm text-gray-500 mt-1">Número Exibido</div>
                      </div>
                      <div className="p-4 border rounded-lg text-center" style={{ background: darkMode ? "#1e1e1e" : "#f9fafb" }}>
                        <div className="text-3xl font-bold text-purple-600">
                          {getPhoneQuality.data.verifiedName || "Não verificado"}
                        </div>
                        <div className="text-sm text-gray-500 mt-1">Nome Verificado</div>
                      </div>
                    </div>

                    {getPhoneQuality.data.qualityRating === "RED" && (
                      <div className="p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
                        <div className="flex items-center gap-2 text-red-700 dark:text-red-300 mb-2">
                          <AlertTriangle className="w-5 h-5" />
                          <strong>Atenção:</strong> Número com qualidade baixa. Risco de bloqueio/banning.
                        </div>
                        <p className="text-sm text-red-600 dark:text-red-400">
                          Motivos comuns: muitos bloqueios, denúncias de spam, envio em massa sem opt-in, templates rejeitados.
                        </p>
                      </div>
                    )}

                    <div className="p-4 border rounded-lg" style={{ background: darkMode ? "#1e1e1e" : "#f9fafb" }}>
                      <h4 className="font-medium mb-3">O que afeta a qualidade:</h4>
                      <ul className="text-sm space-y-1 text-gray-600 dark:text-gray-400">
                        <li>• Taxa de bloqueio pelos usuários</li>
                        <li>• Denúncias de spam</li>
                        <li>• Envio fora da janela de 24h sem template aprovado</li>
                        <li>• Templates rejeitados ou de baixa qualidade</li>
                        <li>• Falta de opt-in explícito dos contatos</li>
                        <li>• Frequência excessiva de mensagens</li>
                      </ul>
                    </div>

                    <Button variant="outline" size="sm" onClick={() => utils.apiConfig.getPhoneQuality.invalidate({ phoneNumberId: whatsappPhoneId })} className="w-full">
                      <RefreshCw className="w-3 h-3 mr-1" /> Atualizar Status
                    </Button>
                  </>
                ) : (
                  <div className="text-center py-8 text-gray-500">
                    <p>Configure WhatsApp Business API (Access Token + Phone Number ID) para ver a qualidade do número.</p>
                    <Button variant="outline" size="sm" className="mt-4" onClick={() => setActiveTab("config")}>
                      Ir para Configuração
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </>
  );
}