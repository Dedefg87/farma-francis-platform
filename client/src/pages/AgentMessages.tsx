import React, {
  useState,
  useEffect,
  useRef,
  useMemo,
  useCallback,
} from "react";
import { trpc } from "@/lib/trpc";
import type { Conversation } from "@shared/types/conversations";
import AgentTopBar from "@/components/AgentTopBar";
import { PDFPreview } from "@/components/PDFPreview";
import { ImageLightbox } from "@/components/ImageLightbox";
import { BroadcastListManager } from "@/components/BroadcastListManager";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { useQueryClient } from "@tanstack/react-query";
import { renderContentWithLinks } from "@/utils/text-format";
import { hasSession } from "@/lib/auth";

import { getImageSrc } from "@/utils/image-url";


/**
 * Extrai o MIME type real de um arquivo.
 * Prioriza o MIME type do data URL (mais confiável) sobre o fileType do banco.
 */
function getMimeType(
  fileUrl: string | null | undefined,
  fileType: string | null | undefined
): string {
  // Se tem data URL, extrair MIME type dele (mais confiável)
  if (fileUrl?.startsWith("data:")) {
    const mimeMatch = fileUrl.match(/^data:([^;]+);/);
    if (mimeMatch && mimeMatch[1]) {
      return mimeMatch[1];
    }
  }
  // Fallback para o fileType do banco
  return fileType || "";
}
import {
  ChevronLeft,
  ChevronDown,
  ChevronUp,
  MessageSquare,
  Clock,
  User,
  Send,
  Paperclip,
  Smile,
  ArrowDownUp,
  Plus,
  Inbox,
  Mail,
  BellOff,
  Bell,
  Search,
  Image as ImageIcon,
  Users,
  ArrowRightLeft,
  XCircle,
  Video,
  Tag,
  FileText,
  X,
  Megaphone,
  Keyboard,
  Trash2,
  Send,
  CornerUpLeft,
  Mic,
  Pencil,
} from "lucide-react";
import { MessageMedia } from "@/components/shared/MessageMedia";
import { TodayDivider, firstMessageTodayId } from "@/components/TodayDivider";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatDistanceToNow } from "date-fns";
import { ptBR } from "date-fns/locale";
import EmojiPicker, { EmojiClickData } from "emoji-picker-react";
import QuickRepliesModal from "@/components/QuickRepliesModal";
import NewConversationModal from "@/components/NewConversationModal";
import PullConversationModal from "@/components/PullConversationModal";
import CRMPanel from "@/components/CRMPanel";
import { useNotificationSound } from "@/hooks/useNotificationSound";
import { toast } from "sonner";
import { useAuth } from "@/_core/hooks/useAuth";
import { shouldNotifyAgent, conversationOwner } from "@/lib/notificationGuard";
import { useLocation } from "wouter";
import { applyQuickReplyVariables } from "@/lib/quickReplyVariables";

export default function AgentMessages() {
  const { user } = useAuth();
  const [, setLocation] = useLocation();
  const [selectedConversationId, setSelectedConversationId] = useState<
    number | null
  >(() => {
    // Bug 2 fix: Restore selected conversation from sessionStorage
    const saved = sessionStorage.getItem('selectedConversationId');
    return saved ? parseInt(saved, 10) : null;
  });
  const [crmCustomerId, setCrmCustomerId] = useState<number | null>(null);
  const [crmCustomerName, setCrmCustomerName] = useState<string>("");
  const [crmCustomerPhone, setCrmCustomerPhone] = useState<string>("");
  const [message, setMessage] = useState("");
  const messageDraftsRef = useRef<Record<string, string>>({});
  const [showQuickReplies, setShowQuickReplies] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const emojiPickerRef = useRef<HTMLDivElement>(null);
  const [sortOrder, setSortOrder] = useState<string>(() => {
    return localStorage.getItem("conversationSortOrder") || "newest_last";
  });
  const [notificationsMuted, setNotificationsMuted] = useState<boolean>(() => {
    return localStorage.getItem("notificationsMuted") === "true";
  });
  const [showNewConversation, setShowNewConversation] = useState(false);
  const [showPullConversation, setShowPullConversation] = useState(false);
  const [showBroadcastModal, setShowBroadcastModal] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [channelFilter, setChannelFilter] = useState<string>("all");
  const [showMessageSearch, setShowMessageSearch] = useState(false);
  const [messageSearchQuery, setMessageSearchQuery] = useState("");
  const [showMediaDialog, setShowMediaDialog] = useState(false);
  const [pdfPreview, setPdfPreview] = useState<{
    open: boolean;
    url: string | null;
    fileName?: string;
    messageId?: number;
    fileType?: string;
  }>({ open: false, url: null });
  
  // Image Lightbox state
  const [imageLightbox, setImageLightbox] = useState<{
    open: boolean;
    initialIndex: number;
  }>({ open: false, initialIndex: 0 });
  
  // Prevenir fechamento imediato do modal
  const pdfPreviewJustOpened = useRef(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [filePreview, setFilePreview] = useState<string | null>(null);
  const [showTransferDialog, setShowTransferDialog] = useState(false);
  const [showCloseDialog, setShowCloseDialog] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [selectedMsgId, setSelectedMsgId] = useState<number | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  // [UNREAD-PERSIST] restaura marcações "não lida" do sessionStorage (antes só em memória,
  // e o auto-marcar-lida no reload apagava o badge)
  const manuallyMarkedUnreadRef = useRef<Set<string>>(
    (() => {
      try {
        const raw = sessionStorage.getItem('manuallyMarkedUnread');
        return raw ? new Set<string>(JSON.parse(raw)) : new Set<string>();
      } catch {
        return new Set<string>();
      }
    })()
  );
  const persistManuallyMarkedUnread = useCallback(() => {
    try {
      sessionStorage.setItem(
        'manuallyMarkedUnread',
        JSON.stringify([...manuallyMarkedUnreadRef.current])
      );
    } catch {
      /* noop */
    }
  }, []);
  const suppressAutoSelectRef = useRef(false);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 767px)");
    const sync = () => setIsMobile(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  const [showConferenceDialog, setShowConferenceDialog] = useState(false);
  const [showForwardDialog, setShowForwardDialog] = useState(false);
  const [showStickerPicker, setShowStickerPicker] = useState(false);
  const [showAudioRecorder, setShowAudioRecorder] = useState(false);
  const [audioRecording, setAudioRecording] = useState(false);
  const [audioChunks, setAudioChunks] = useState<Blob[]>([]);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [editedMessageId, setEditedMessageId] = useState<number | null>(null);
  const [editMessageText, setEditMessageText] = useState("");
  const [showDeleteOptions, setShowDeleteOptions] = useState<{ msgId: number | null; top: number; left: number } | null>(null);
  const [messageReactions, setMessageReactions] = useState<Record<number, string>>({});
  const [messageStatus, setMessageStatus] = useState<Record<number, string>>({});
  const [forwardMessageId, setForwardMessageId] = useState<number | null>(null);
  const [replyToMsg, setReplyToMsg] = useState<{ id: number; externalId?: string; content: string } | null>(null);
  const [forwardTargetType, setForwardTargetType] = useState<"agent" | "customer">("agent");
  const [forwardTargetAgentId, setForwardTargetAgentId] = useState<string>("");
  const [forwardTargetCustomerPhone, setForwardTargetCustomerPhone] = useState<string>("");
  const [forwardTargetProvider, setForwardTargetProvider] = useState<"whatsapp" | "instagram">("whatsapp");
  const [manualPhoneInput, setManualPhoneInput] = useState<string>("");
  const [transferAgentId, setTransferAgentId] = useState<string>("");
  const [closeReason, setCloseReason] = useState("conversa_anterior");
  const [showCloseAllDialog, setShowCloseAllDialog] = useState(false);
  const [closeAllMessage, setCloseAllMessage] = useState("Obrigado pelo contato! Atendimento encerrado.");
  const [closeAllLoading, setCloseAllLoading] = useState(false);
  const [closeAllReason, setCloseAllReason] = useState("conversa_anterior");
  const [conferenceLink, setConferenceLink] = useState("");
  const [showCRMPanel, setShowCRMPanel] = useState(false);
  const [showNewOptionsModal, setShowNewOptionsModal] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [showInternalMessages, setShowInternalMessages] = useState(true);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const isAtBottomRef = useRef<boolean>(true);
  const hasInitiallyScrolledRef = useRef<boolean>(false);
  const previousMessagesCountRef = useRef<number>(0);
  const previousConversationsRef = useRef<number[]>([]);
  const previousTotalUnreadRef = useRef<number>(0);
  const { playNotificationSound } = useNotificationSound();
  const queryClient = useQueryClient();
  const utils = trpc.useUtils();

  // Buscar contatos recentes para o dropdown de encaminhar para cliente
  const { data: recentContacts = [], isLoading: loadingRecentContacts } = trpc.conversations.recentContacts.useQuery(
    { limit: 30 },
    { enabled: true }
  );

  // DEBUG: Log component mount
  useEffect(() => {
  }, []);

  // DEBUG: Log pdfPreview state changes
  useEffect(() => {
  }, [pdfPreview]);

  // === SSE Connection for Real-time Messages ===
  useEffect(() => {
    if (!user?.id) return;

    let eventSource: EventSource | null = null;
    let reconnectTimeout: ReturnType<typeof setTimeout>;
    let reconnectAttempt = 0;

    const connect = () => {
      try {
        // Set JWT token in cookie for SSE authentication
        const token = localStorage.getItem("jti");
        if (token) {
          // Use lax for broader compatibility (works on both HTTP and HTTPS)
          document.cookie = `jti=${token}; path=/; samesite=lax`;
        }

        // withCredentials: true sends cookies automatically
        eventSource = new EventSource("/api/events", { withCredentials: true });

        eventSource.onopen = () => {
          setIsConnected(true);
          reconnectAttempt = 0;
        };

        eventSource.onmessage = event => {
          try {
            const data = JSON.parse(event.data);

            // [REMOTE-LOGOUT] admin deslogou este usuário remotamente
            if (data.type === "auth:force-logout") {
              try {
                localStorage.removeItem("jti");
                localStorage.removeItem("auth-token");
                sessionStorage.removeItem("auth-token");
              } catch (e) {}
              try {
                document.cookie = "jti=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT";
                document.cookie = "authToken=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT";
                document.cookie = "session=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT";
              } catch (e) {}
              try { eventSource?.close(); } catch (e) {}
              clearTimeout(reconnectTimeout);
              window.location.href = "/login";
              return;
            }

            // Sussurro do admin: atualiza a lista de conversas e a conversa aberta.
            if (data.type === "internal:message") {
              utils.internalMessages.list.invalidate();
              utils.internalMessages.unreadByConversation.invalidate();
              if (!notificationsMuted) {
                playNotificationSound();
                toast.info("Novo sussurro do admin", {
                  description: data.data?.content
                    ? String(data.data.content).slice(0, 120)
                    : undefined,
                });
              }
              return;
            }

            if (
              data.type === "message:new" ||
              data.type === "MESSAGE_NEW" ||
              data.type === "conversation:update" ||
              data.type === "conversation:new" ||
              data.type === "conversation:read" ||
              data.type === "message:reaction" ||
              data.type === "message:deleted" ||
              (data.type === "messages.update" && data.data?.fromMe === false)
            ) {
              // Play notification sound if not muted (only for new messages)
              if (
                !notificationsMuted &&
                (data.type === "message:new" || data.type === "MESSAGE_NEW") &&
                shouldNotifyAgent(data.data?.assignedTo ?? data.data?.assigned_to, user?.id)
              ) {
                playNotificationSound();
              }

              // Invalidar via utils do tRPC (chaves de query do tRPC v11 são prefixadas por [rota])
              utils.conversations.list.invalidate();
              utils.conversations.listActive.invalidate();

              const conversationId = data.data?.conversationId;
              // Invalida as queries de mensagens (prefixo da procedure messages.list)
              utils.messages.list.invalidate({ conversation_id: conversationId });

  // [FIX] Auto-select no SSE REMOVIDO: mensagem nova NAO troca a conversa aberta.
  // A lista atualiza, o som toca e o badge de nao-lida sinaliza; a troca e somente por clique.

              // For conversation:update, also force-refetch current messages
              if (data.type === "conversation:update" && data.data?.conversationId) {
                utils.messages.list.invalidate();
              }

              // Handle reaction events from SSE (realtime)
              if (data.type === "message:reaction" && data.data) {
                setMessageReactions(prev => {
                  const next = { ...prev };
                  if (data.data.messageId) {
                    const msgId = Number(data.data.messageId);
                    if (!isNaN(msgId)) {
                      if (data.data.reaction) {
                        next[msgId] = data.data.reaction;
                      } else {
                        delete next[msgId];
                      }
                    }
                  }
                  return next;
                });
              }

              // Handle deleted messages from SSE (realtime)
              if (data.type === "message:deleted" && data.data?.messageId) {
                const deletedId = Number(data.data.messageId);
                if (!isNaN(deletedId)) {
                  // Force refetch to remove the deleted message from the list
                  refetchMessages();
                  refetchConversations();
                }
              }
            }
          } catch (e) {
            console.error("[AgentSSE] Parse error:", e, "Raw data:", event.data);
          }
        };

        eventSource.onerror = err => {
          // ERR_HTTP2_PROTOCOL_ERROR is common on Railway (HTTP/2 proxy doesn't support SSE)
          // Don't log it loudly — it's expected behavior
          if (reconnectAttempt === 0) {
            console.warn("[AgentSSE] Connection failed (Railway HTTP/2 proxy).");
          }
          setIsConnected(false);
          eventSource?.close();

          // Reconnect with exponential backoff (cap at 60s to avoid too many failed connections)
          const delay = Math.min(1000 * Math.pow(2, reconnectAttempt), 5000);
          reconnectTimeout = setTimeout(() => {
            reconnectAttempt++;
            connect();
          }, delay);
        };
      } catch (e) {
        console.error("[AgentSSE] Connection failed:", e);
      }
    };

    connect();

    return () => {
      eventSource?.close();
      clearTimeout(reconnectTimeout);
    };
  }, [user?.id, notificationsMuted, queryClient, utils]); // playNotificationSound removido: recriava o EventSource a cada render

  // Atualizar localStorage quando ordenação mudar
  useEffect(() => {
    localStorage.setItem("conversationSortOrder", sortOrder);
  }, [sortOrder]);

  // Atualizar localStorage quando notificações mudarem
  useEffect(() => {
    localStorage.setItem("notificationsMuted", String(notificationsMuted));
  }, [notificationsMuted]);

  // Função para calcular badge de tempo
  const getTimeBadge = (lastMessageAt: Date | string | null) => {
    if (!lastMessageAt)
      return { text: "Novo", color: "bg-gray-100 text-gray-600" };

    const now = new Date();
    const lastMessage = new Date(lastMessageAt);
    const diffMinutes = Math.floor(
      (now.getTime() - lastMessage.getTime()) / (1000 * 60)
    );

    if (diffMinutes < 5) {
      return {
        text: `${diffMinutes}min`,
        color: "bg-green-100 text-green-700",
      };
    } else if (diffMinutes < 30) {
      return {
        text: `${diffMinutes}min`,
        color: "bg-yellow-100 text-yellow-700",
      };
    } else if (diffMinutes < 60) {
      return { text: `${diffMinutes}min`, color: "bg-red-100 text-red-700" };
    } else {
      const diffHours = Math.floor(diffMinutes / 60);
      return { text: `${diffHours}h`, color: "bg-red-100 text-red-700" };
    }
  };

  const sortOptions = [
    {
      value: "newest_last",
      label: "Por ordem de chegada (mais novos ao final)",
    },
    { value: "oldest_first", label: "Há mais tempo aberto primeiro" },
    { value: "newest_first", label: "Há menos tempo aberto primeiro" },
    { value: "recent_message", label: "Última mensagem mais recente primeiro" },
    { value: "unread_first", label: "Mensagens não lidas primeiro" },
  ];

  // Buscar conversas ativas do agente
  const {
    data: conversations,
    isLoading: loadingConversations,
    refetch: refetchConversations,
  } = trpc.conversations.list.useQuery(
    {},
    {
      enabled: hasSession(),
      refetchInterval: false, // SSE cuida das atualizações em tempo real
    }
  );

  const { data: loggedAgents } = trpc.conversations.loggedAgents.useQuery(
    undefined,
    {
      enabled: showTransferDialog,
    }
  );

  // Filtrar e ordenar conversas
  const sortedConversations = useMemo(() => {
    if (!conversations) return [];
    const sorted = [...conversations];

    switch (sortOrder) {
      case "newest_last":
        return sorted.sort(
          (a, b) =>
            new Date(a.openedAt).getTime() - new Date(b.openedAt).getTime()
        );
      case "oldest_first":
        return sorted.sort(
          (a, b) =>
            new Date(a.openedAt).getTime() - new Date(b.openedAt).getTime()
        );
      case "newest_first":
        return sorted.sort(
          (a, b) =>
            new Date(b.openedAt).getTime() - new Date(a.openedAt).getTime()
        );
      case "recent_message":
        return sorted.sort((a, b) => {
          const aTime = a.lastMessageAt
            ? new Date(a.lastMessageAt).getTime()
            : 0;
          const bTime = b.lastMessageAt
            ? new Date(b.lastMessageAt).getTime()
            : 0;
          return bTime - aTime;
        });
      case "unread_first":
        return sorted.sort((a, b) => {
          if (a.unreadCount && !b.unreadCount) return -1;
          if (!a.unreadCount && b.unreadCount) return 1;
          return 0;
        });
      default:
        return sorted;
    }
  }, [conversations, sortOrder]);

  // Aplicar busca e filtros
  const filteredConversations = useMemo(() => {
    let filtered = sortedConversations;

    // Filtro de busca
    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase();
      filtered = filtered.filter(
        conv =>
          (conv.customerName || "").toLowerCase().includes(query) ||
          conv.customerPhone?.toLowerCase().includes(query) ||
          (conv.lastMessagePreview || "").toLowerCase().includes(query)
      );
    }

    // Filtro de canal
    if (channelFilter !== "all") {
      filtered = filtered.filter(conv => conv.channel === channelFilter);
    }

    return filtered;
  }, [sortedConversations, searchQuery, channelFilter]);

  // Auto-selecionar primeira conversa se nenhuma estiver selecionada
  useEffect(() => {
    if (!selectedConversationId && filteredConversations.length > 0 && !suppressAutoSelectRef.current) {
      const firstConv = filteredConversations[0];
      const convId = Number(firstConv.id);
      setSelectedConversationId(convId);
      sessionStorage.setItem('selectedConversationId', String(convId));
    }
  }, [filteredConversations, selectedConversationId]);

  // Validar se a conversa selecionada ainda existe na lista
  useEffect(() => {
    if (selectedConversationId && filteredConversations.length > 0) {
      const exists = filteredConversations.find(c => Number(c.id) === selectedConversationId);
      if (!exists) {
        // Conversa não está mais na lista — selecionar a primeira
        const firstConv = filteredConversations[0];
        const convId = Number(firstConv.id);
        setSelectedConversationId(convId);
        sessionStorage.setItem('selectedConversationId', String(convId));
      }
    }
  }, [filteredConversations, selectedConversationId]);

  // Carrega o rascunho (draft) da conversa ao trocar de atendimento
  useEffect(() => {
    if (selectedConversationId == null) {
      setMessage("");
      return;
    }
    const key = String(selectedConversationId);
    setMessage(messageDraftsRef.current[key] ?? "");
  }, [selectedConversationId]);

  // Buscar mensagens da conversa selecionada

  const {
    data: messages,
    isLoading: loadingMessages,
    refetch: refetchMessages,
  } = trpc.messages.list.useQuery(
    { conversation_id: selectedConversationId! },
    {
      enabled: !!selectedConversationId,
      refetchInterval: false, // SSE cuida das atualizações em tempo real
      onSuccess: (data) => {
        if (data && data.length > 0) {
        }
      },
      onError: (error) => {
        console.error(`[AgentMessages] Error loading messages:`, error);
      }
    }
  );

  const filteredMessages = useMemo(() => {
    if (!messages) return [];
    if (!messageSearchQuery.trim()) return messages;
    const query = messageSearchQuery.toLowerCase();
    return messages.filter(msg => msg.content?.toLowerCase().includes(query));
  }, [messages, messageSearchQuery]);

  // === Sussurros do admin (mensagens internas) ===
  const { data: internalMessages } = trpc.internalMessages.list.useQuery(
    { conversation_id: selectedConversationId! },
    { enabled: !!selectedConversationId, refetchInterval: false }
  );

  const { data: unreadInternalByConversation } =
    trpc.internalMessages.unreadByConversation.useQuery(undefined, {
      enabled: !!user?.id,
      refetchInterval: false,
    });

  const unreadInternalMap = useMemo(() => {
    const map = new Map<number, number>();
    for (const item of unreadInternalByConversation || []) {
      map.set(Number(item.conversationId), Number(item.count) || 0);
    }
    return map;
  }, [unreadInternalByConversation]);

  const markInternalReadMutation = trpc.internalMessages.markRead.useMutation({
    onSuccess: () => {
      utils.internalMessages.list.invalidate();
      utils.internalMessages.unreadByConversation.invalidate();
    },
  });

  const lastMarkedInternalRef = useRef<string>("");
  useEffect(() => {
    if (!selectedConversationId) return;
    const unread = (internalMessages || []).filter(m => !m.readAt);
    if (unread.length === 0) return;
    const last = unread[unread.length - 1];
    const key = `${selectedConversationId}:${unread.length}:${last?.id ?? ""}`;
    if (lastMarkedInternalRef.current === key) return;
    lastMarkedInternalRef.current = key;
    markInternalReadMutation.mutate({
      conversation_id: selectedConversationId,
    });
  }, [selectedConversationId, internalMessages]);

  // [FEAT] Linha divisória acima da primeira mensagem de hoje ("mensagem de hoje")
  const firstTodayMessageId = useMemo(() => {
    return firstMessageTodayId(filteredMessages as any);
  }, [filteredMessages]);

  // [FIX] Primeira mensagem nao lida: ancora a rolagem ao abrir a conversa
  const firstUnreadMessageId = useMemo(() => {
    if (!filteredMessages || filteredMessages.length === 0) return null;
    const m = filteredMessages.find((x: unknown) => (x as any).senderType === "customer" && !(x as any).readAt);
    return m ? (m as any).id : null;
  }, [filteredMessages]);

  const mediaItems = useMemo(() => {
    if (!messages) return [];
    return messages.filter(msg => msg.fileUrl);
  }, [messages]);

  // Lista de imagens para o lightbox
  const imageItems = useMemo(() => {
    if (!messages) return [];
    return messages
      .filter(msg => msg.fileUrl && getMimeType(msg.fileUrl, msg.fileType)?.startsWith?.("image/"))
      .map(msg => ({
        id: msg.id,
        fileUrl: msg.fileUrl!,
        fileName: msg.fileName,
        fileType: msg.fileType,
        fileSize: msg.fileSize,
      }));
  }, [messages]);

  const markAsUnreadMutation = trpc.conversations.markAsUnread.useMutation({
    onSuccess: () => {
      utils.conversations.list.invalidate();
      utils.conversations.listActive.invalidate();
    },
    onError: (err) => {
      toast.error(`Erro ao marcar como não lida: ${err.message}`);
    },
  });

  const handleMarkAsUnread = (id: string) => {
    setCtxMenu(null);
    manuallyMarkedUnreadRef.current.add(id);
    persistManuallyMarkedUnread();
    markAsUnreadMutation.mutate({ id });
  };

  // Fechar menu de contexto ao clicar fora
  useEffect(() => {
    if (!ctxMenu) return;
    const closeMenu = () => setCtxMenu(null);
    document.addEventListener("mousedown", closeMenu);
    document.addEventListener("keydown", closeMenu);
    return () => {
      document.removeEventListener("mousedown", closeMenu);
      document.removeEventListener("keydown", closeMenu);
    };
  }, [ctxMenu]);

  // Mutation para enviar mensagem
  const sendMessageMutation = trpc.messages.send.useMutation({
    onSuccess: () => {
      if (selectedConversationId != null) {
        delete messageDraftsRef.current[String(selectedConversationId)];
      }
      setMessage("");
      refetchMessages();
      refetchConversations();
    },
    onError: error => {
      toast.error(`Erro ao enviar mensagem: ${error.message}`);
    },
  });

  const handleCreateConference = () => {
    if (!selectedConversationId) return;
    const roomId = `farma-francis-${selectedConversationId}-${Date.now()}`;
    const link = `https://meet.jit.si/${roomId}`;
    setConferenceLink(link);
    setShowConferenceDialog(true);
  };

  const transferConversationMutation = trpc.conversations.transfer.useMutation({
    onSuccess: () => {
      toast.success("Conversa transferida com sucesso");
      setShowTransferDialog(false);
      setTransferAgentId("");
      refetchConversations();
      setSelectedConversationId(null);
    },
    onError: error => {
      toast.error(`Erro ao transferir: ${error.message}`);
    },
  });

  const closeConversationMutation = trpc.conversations.close.useMutation({
    onSuccess: () => {
      toast.success("Conversa encerrada");
      setShowCloseDialog(false);
      setSelectedConversationId(null);
      sessionStorage.removeItem('selectedConversationId');
      utils.conversations.list.invalidate();
      refetchConversations();;
    },
    onError: error => {
      toast.error(`Erro ao encerrar: ${error.message}`);
    },
  });

  const closeAllConversationMutation = {
    mutate: async () => {
      setCloseAllLoading(true);
      try {
        const res = await fetch("/api/system/close-conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
        });
        const data = await res.json();
        if (data.success) {
          toast.success(`${data.closed || 0} conversas encerradas`);
          utils.conversations.list.invalidate();
          refetchConversations();
          setShowCloseAllDialog(false);
        }
      } catch (err) {
        toast.error("Erro ao encerrar conversas");
      } finally {
        setCloseAllLoading(false);
      }
    },
    isPending: closeAllLoading,
  };

  // Bug 1 fix: Delete message mutation
  const deleteMessageMutation = trpc.messages.delete.useMutation({
    onSuccess: () => {
      toast.success("Mensagem excluída");
      // Force immediate cache invalidation
      utils.messages.list.invalidate();
      refetchMessages();
    },
    onError: error => {
      toast.error(`Erro ao excluir mensagem: ${error.message}`);
    },
  });

  // Forward message mutation
  const forwardMessageMutation = trpc.messages.forward.useMutation({
    onSuccess: () => {
      toast.success("Mensagem encaminhada com sucesso!");
      setShowForwardDialog(false);
      setForwardMessageId(null);
      setForwardTargetAgentId("");
      setForwardTargetCustomerPhone("");
    },
    onError: error => {
      toast.error(`Erro ao encaminhar: ${error.message}`);
    },
  });

  // Função para selecionar conversa e marcar como lida

  // [FIX] Auto-select de conversa com nao-lida REMOVIDO: o sistema nao pula mais sozinho
  // para a conversa mais recente. Notificacoes (badge) continuam normais; a troca e somente manual (clique).

  const handleSelectConversation = useCallback(async (conversationId: number) => {
    // Selecionar conversa visualmente
    setSelectedConversationId(conversationId);
    suppressAutoSelectRef.current = false;
    // Ao selecionar a conversa, reativa o auto-marcar como lida
    manuallyMarkedUnreadRef.current.delete(String(conversationId));
    persistManuallyMarkedUnread();
    // Bug 2 fix: Persist to sessionStorage
    sessionStorage.setItem('selectedConversationId', String(conversationId));

    // Auto-assign se a conversa não tem agente
    const conv = conversations?.find(c => Number(c.id) === conversationId);
    if (conv && !conv.assignedAgentId) {
      try {
        await trpc.conversations.update.mutate({
          id: String(conversationId),
          assignedTo: String(user?.id),
          status: 'assigned'
        });
        refetchConversations();
      } catch (err) {
        console.error('[AgentMessages] Auto-assign failed:', err);
      }
    }

    // Chamar endpoint REST direto e sincronizar o cache após marcar como lida
    try {
      const res = await fetch(`/api/conversations/${conversationId}/mark-read`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      if (res.ok) {
        utils.conversations.list.invalidate();
      }
    } catch (error) {
      console.error("[AgentMessages] Erro ao marcar como lida:", error);
    }
  }, [utils, persistManuallyMarkedUnread]);

  // Scroll inteligente: só auto-scroll se estiver no final
  const scrollToBottom = useCallback((force = false) => {
    if (!messagesContainerRef.current) return;
    const container = messagesContainerRef.current;
    const isAtBottom = container.scrollHeight - container.scrollTop <= container.clientHeight + 100;
    if (force || isAtBottom) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, []);

  const handleScroll = useCallback(() => {
    if (!messagesContainerRef.current) return;
    const container = messagesContainerRef.current;
    const isAtBottom = container.scrollHeight - container.scrollTop <= container.clientHeight + 100;
    isAtBottomRef.current = isAtBottom;
  }, []);

  // Resets: when conversation changes, allow scroll to bottom on new conversation
  useEffect(() => {
    hasInitiallyScrolledRef.current = false;
    isAtBottomRef.current = true;
  }, [selectedConversationId]);

  // [FIX] Scroll inicial: posiciona na primeira mensagem nao lida; se nao houver, vai ao fim
  useEffect(() => {
    if (hasInitiallyScrolledRef.current || !messages || messages.length === 0) return;
    const anchor = document.getElementById("first-unread-anchor");
    if (anchor) {
      anchor.scrollIntoView({ block: "start" });
    } else {
      scrollToBottom(true);
    }
    hasInitiallyScrolledRef.current = true;
  }, [messages, scrollToBottom, firstUnreadMessageId]);

  // Scroll condicional para novas mensagens
  useEffect(() => {
    if (hasInitiallyScrolledRef.current && isAtBottomRef.current && messages && messages.length > 0) {
      scrollToBottom();
    }
  }, [messages?.length, scrollToBottom]);

  // Detectar novas mensagens e tocar som de notificação
  useEffect(() => {
    if (!messages || messages.length === 0) {
      previousMessagesCountRef.current = 0;
      return;
    }

    const currentCount = messages.length;
    const previousCount = previousMessagesCountRef.current;

    // Se há novas mensagens e não é a primeira carga
    if (previousCount > 0 && currentCount > previousCount) {
      // Verificar se a última mensagem é do cliente (não do agente)
      const lastMessage = messages[messages.length - 1];
      if (lastMessage.senderType === "customer" && !notificationsMuted) {
        playNotificationSound();
      }
    }

    // Atualizar contador
    previousMessagesCountRef.current = currentCount;
  }, [messages, notificationsMuted, playNotificationSound]);

  // Detectar novas conversas com mensagens não lidas
  useEffect(() => {
    if (!conversations || conversations.length === 0) {
      previousConversationsRef.current = conversations?.map(c => c.id) || [];
      previousTotalUnreadRef.current = 0;
      return;
    }

    // Calcular total de mensagens não lidas
    const myConversations = conversations.filter(
    (c) => shouldNotifyAgent(conversationOwner(c), user?.id)
    );
    const currentTotalUnread = myConversations.reduce(
    (sum, c) => sum + (c.unreadCount || 0),
    0
    );
    const previousTotalUnread = previousTotalUnreadRef.current;

    // Se o número de não lidas aumentou, tocar som
    if (currentTotalUnread > previousTotalUnread && !notificationsMuted) {
      console.log(
        `[AgentMessages] Novas mensagens não lidas: ${previousTotalUnread} -> ${currentTotalUnread}`
      );
      playNotificationSound();
    }

    // Atualizar referências
    previousTotalUnreadRef.current = currentTotalUnread;
    previousConversationsRef.current = conversations.map(c => c.id);
  }, [conversations, notificationsMuted, playNotificationSound]);

  // Auto-marcar como lida quando mensagem chega na conversa ativa
  useEffect(() => {
    if (!selectedConversationId || !conversations) return;

    const activeConversation = conversations.find(c => Number(c.id) === selectedConversationId);
    
    // Se a conversa ativa tem mensagens não lidas, marcar como lida
    // Exceto quando o agente pediu explicitamente "marcar como não lida" (evita o auto-marca imediatamente limpar o badge)
    const isManuallyUnread = manuallyMarkedUnreadRef.current.has(String(selectedConversationId));
    if (activeConversation && activeConversation.unreadCount > 0 && !isManuallyUnread) {
      
      // Chamar endpoint REST e sincronizar o cache após marcar como lida
      fetch(`/api/conversations/${selectedConversationId}/mark-read`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      })
        .then(() => utils.conversations.list.invalidate())
        .catch(err => console.error("[AgentMessages] Erro auto-mark:", err));
    }
  }, [conversations, selectedConversationId, utils]);

  const handleBackToList = useCallback(() => {
    suppressAutoSelectRef.current = true;
    setSelectedConversationId(null);
  }, []);

  // Função para abrir lightbox de imagens
  const handleImageClick = useCallback(
    (messageId: number) => {
      const index = imageItems.findIndex((img) => img.id === messageId);
      if (index >= 0) {
        setImageLightbox({ open: true, initialIndex: index });
      }
    },
    [imageItems]
  );

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Validar tamanho (máximo 16MB)
    if (file.size > 16 * 1024 * 1024) {
      alert("Arquivo muito grande. Tamanho máximo: 16MB");
      return;
    }

    setSelectedFile(file);

    // Criar preview para imagens
    if (file.type?.startsWith?.("image/")) {
      const reader = new FileReader();
      reader.onloadend = () => {
        setFilePreview(reader.result as string);
      };
      reader.readAsDataURL(file);
    } else if (file.type?.startsWith?.("video/")) {
      // Criar thumbnail para vídeos
      const video = document.createElement("video");
      video.src = URL.createObjectURL(file);
      video.currentTime = 1;
      video.onloadeddata = () => {
        const canvas = document.createElement("canvas");
        canvas.width = 160;
        canvas.height = 90;
        const ctx = canvas.getContext("2d");
        ctx?.drawImage(video, 0, 0, canvas.width, canvas.height);
        setFilePreview(canvas.toDataURL("image/jpeg"));
        URL.revokeObjectURL(video.src);
      };
    } else {
      setFilePreview(null);
    }
  };

  const handleRemoveFile = () => {
    setSelectedFile(null);
    setFilePreview(null);
  };

  const deleteConversationMutation = trpc.conversations.delete.useMutation({
    onSuccess: () => {
      toast.success("Conversa excluida com sucesso");
      setSelectedConversationId(null);
      refetchConversations();
    },
    onError: (err: unknown) => {
      toast.error("Erro ao excluir conversa: " + err.message);
    },
  });

  const handleSendMessage = () => {
    if ((!message.trim() && !selectedFile) || !selectedConversationId) return;

    // Se tem arquivo, converter para base64 e enviar
    if (selectedFile) {
      const reader = new FileReader();
      reader.onloadend = () => {
        sendMessageMutation.mutate({
          conversation_id: selectedConversationId,
          content: message.trim() || "",
          fileUrl: reader.result as string,
          fileName: selectedFile.name,
          fileType: selectedFile.type,
          fileSize: selectedFile.size,
          replyToMessageId: replyToMsg?.id ?? undefined,
          replyToExternalId: replyToMsg?.externalId,
        });
        setSelectedFile(null);
        setFilePreview(null);
        setMessage("");
        setReplyToMsg(null);
      };
      reader.readAsDataURL(selectedFile);
    } else {
      sendMessageMutation.mutate({
        conversation_id: selectedConversationId,
        content: message,
        replyToMessageId: replyToMsg?.id,
        replyToExternalId: replyToMsg?.externalId,
      });
      setReplyToMsg(null);
    }
  };

  // === NOVAS FUNÇÕES: Stickers, Áudio (voz), Edição, Reações, Delete ===

  // Stickers pré-definidos (pacote estilo WhatsApp)
  const stickers = [
    { id: 1, emoji: "😂", url: "https://github.com/WhatsApp/stickers/raw/main/cute/cute1.webp", name: "Rindo" },
    { id: 2, emoji: "❤️", url: "https://github.com/WhatsApp/stickers/raw/main/cute/cute2.webp", name: "Amo" },
    { id: 3, emoji: "😍", url: "https://github.com/WhatsApp/stickers/raw/main/cute/cute3.webp", name: "Paixão" },
    { id: 4, emoji: "😮", url: "https://github.com/WhatsApp/stickers/raw/main/cute/cute4.webp", name: "Surpreso" },
    { id: 5, emoji: "😭", url: "https://github.com/WhatsApp/stickers/raw/main/cute/cute5.webp", name: "Chorando" },
    { id: 6, emoji: "👍", url: "https://github.com/WhatsApp/stickers/raw/main/cute/cute6.webp", name: "Aprovado" },
    { id: 7, emoji: "🙏", url: "https://github.com/WhatsApp/stickers/raw/main/cute/cute7.webp", name: "Obrigado" },
    { id: 8, emoji: "🎉", url: "https://github.com/WhatsApp/stickers/raw/main/cute/cute8.webp", name: "Parabéns" },
  ];

  const handleStickerSelect = (sticker: { id: number; emoji: string; url: string; name: string }) => {
    if (!selectedConversationId) return;
    setShowStickerPicker(false);
    sendMessageMutation.mutate({
      conversation_id: selectedConversationId,
      content: `[Figurinha] ${sticker.emoji} ${sticker.name}`,
      fileUrl: sticker.url,
      fileName: `${sticker.name}.webp`,
      fileType: "image/webp",
      replyToMessageId: replyToMsg?.id ?? undefined,
      replyToExternalId: replyToMsg?.externalId,
    });
    setReplyToMsg(null);
  };

  // Gravação de áudio (voice message)
  const startAudioRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mediaRecorder = new MediaRecorder(stream, { mimeType: "audio/ogg; codecs=opus" });
      const chunks: Blob[] = [];

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };

      mediaRecorder.onstop = () => {
        const blob = new Blob(chunks, { type: "audio/ogg; codecs=opus" });
        const url = URL.createObjectURL(blob);
        setAudioUrl(url);
        setAudioChunks(chunks);
        stream.getTracks().forEach(t => t.stop());
      };

      mediaRecorder.onerror = (e) => {
        console.error("[AudioRecorder] Error:", e);
        stream.getTracks().forEach(t => t.stop());
      };

      // Guardar o recorder no window para acesso em stopAudioRecording
      (window as any).__farmaRecorder = mediaRecorder;
      mediaRecorder.start();
      setAudioRecording(true);
      setAudioUrl(null);
    } catch (err) {
      console.error("[AudioRecorder] Não foi possível acessar o microfone:", err);
      toast.error("Não foi possível acessar o microfone");
    }
  };

  const stopAudioRecording = () => {
    const recorder = (window as any).__farmaRecorder;
    if (recorder && audioRecording) {
      recorder.stop();
      setAudioRecording(false);
    }
  };

  const sendAudioMessage = async () => {
    if (!selectedConversationId || !audioUrl || !audioChunks.length) return;

    try {
      const blob = new Blob(audioChunks, { type: "audio/ogg; codecs=opus" });
      // Converter blob para base64 para enviar via API
      const arrayBuffer = await blob.arrayBuffer();
      const base64 = btoa(String.fromCharCode(...new Uint8Array(arrayBuffer)));
      const dataUrl = `data:audio/ogg;codecs=opus;base64,${base64}`;

      sendMessageMutation.mutate({
        conversation_id: selectedConversationId,
        content: "[Áudio]",
        fileUrl: dataUrl,
        fileName: "voz.ogg",
        fileType: "audio/ogg; codecs=opus",
        fileSize: blob.size,
        replyToMessageId: replyToMsg?.id ?? undefined,
        replyToExternalId: replyToMsg?.externalId,
      });

      setAudioUrl(null);
      setAudioChunks([]);
      setShowAudioRecorder(false);
      setReplyToMsg(null);
      URL.revokeObjectURL(audioUrl);
    } catch (err) {
      console.error("[AudioRecorder] Erro ao enviar áudio:", err);
      toast.error("Erro ao enviar mensagem de áudio");
    }
  };

  const cancelAudioRecording = () => {
    setAudioRecording(false);
    setAudioUrl(null);
    setAudioChunks([]);
    setShowAudioRecorder(false);
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    const recorder = (window as any).__farmaRecorder;
    if (recorder && recorder.state === "recording") recorder.stop();
  };

  // Edição de mensagem
  const handleEditMessage = (msgId: number, currentContent: string) => {
    setEditedMessageId(msgId);
    setEditMessageText(currentContent.replace(/^\[Figurinha\] /, "").replace(/^\[Áudio\] /, ""));
  };

  const saveEditMessage = async () => {
    if (!editedMessageId || !editMessageText.trim()) return;
    try {
      await fetch(`/api/messages/${editedMessageId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: editMessageText.trim() }),
      });
      setEditedMessageId(null);
      setEditMessageText("");
      refetchMessages();
      refetchConversations();
      toast.success("Mensagem editada");
    } catch (err) {
      toast.error("Erro ao editar mensagem");
    }
  };

  const cancelEditMessage = () => {
    setEditedMessageId(null);
    setEditMessageText("");
  };

  // Reações
  const handleReactionSelect = (msgId: number, emoji: string) => {
    const current = messageReactions[msgId];
    setMessageReactions(prev => {
      const next = { ...prev };
      if (current === emoji) {
        delete next[msgId]; // toggle off
      } else {
        next[msgId] = emoji;
      }
      return next;
    });

    // Enviar reação via API (trpc)
    trpc.messages.react.mutate({ messageId: String(msgId), emoji }).catch(() => {});
  };

  const getReactionEmoji = (msgId: number) => messageReactions[msgId];

  // Opções de deletar (para todos / para mim)
  const handleShowDeleteOptions = (msgId: number, top: number, left: number) => {
    setShowDeleteOptions({ msgId, top, left });
  };

  const handleDeleteForEveryone = async () => {
    if (!showDeleteOptions?.msgId) return;
    try {
      deleteMessageMutation.mutate({ messageId: showDeleteOptions.msgId });
      setShowDeleteOptions(null);
    } catch (err) {
      toast.error("Erro ao excluir para todos");
    }
  };

  const handleDeleteForMe = async () => {
    if (!showDeleteOptions?.msgId) return;
    try {
      await fetch(`/api/messages/${showDeleteOptions.msgId}/delete-for-me`, {
        method: "DELETE",
      });
      setShowDeleteOptions(null);
      refetchMessages();
      toast.success("Mensagem removida para você");
    } catch (err) {
      toast.error("Erro ao remover mensagem");
    }
  };

  const handleCancelDeleteOptions = () => {
    setShowDeleteOptions(null);
  };

  const handleQuickReplySelect = (content: string) => {
    const next = applyQuickReplyVariables(content, { agentName: user?.name });
    setMessage(next);
    if (selectedConversationId != null) {
      messageDraftsRef.current[String(selectedConversationId)] = next;
    }
    setShowQuickReplies(false);
  };

  const handleEmojiClick = (emojiData: EmojiClickData) => {
    const next = message + emojiData.emoji;
    setMessage(next);
    if (selectedConversationId != null) {
      messageDraftsRef.current[String(selectedConversationId)] = next;
    }
  };

  // Fechar emoji picker, sticker picker e delete options ao clicar fora
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        emojiPickerRef.current &&
        !emojiPickerRef.current.contains(event.target as Node)
      ) {
        setShowEmojiPicker(false);
      }
      // Fechar menu de exclusão se clicar fora
      if (showDeleteOptions) {
        setShowDeleteOptions(null);
      }
      // Fechar sticker picker se clicar fora
      if (showStickerPicker) {
        setShowStickerPicker(false);
      }
    };
    if (showEmojiPicker || showDeleteOptions || showStickerPicker) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [showEmojiPicker, showDeleteOptions, showStickerPicker]);

  const selectedConversation = conversations?.find(
    c => Number(c.id) === selectedConversationId
  );

  // Ensure we don't leak customerId across conversations
  useEffect(() => {
    setCrmCustomerId(null);
    setCrmCustomerName("");
    setCrmCustomerPhone("");
  }, [selectedConversationId]);

  const ensureCustomerMutation = (
    trpc as any
  ).crm.createIfNotExists.useMutation();

  const linkCustomerMutation = (
    trpc as any
  ).conversations.linkCustomer.useMutation();

  const handleOpenCRM = async () => {
    if (!selectedConversation) return;

    if (selectedConversation.customerId) {
      setCrmCustomerId(Number(selectedConversation.customerId));
      setCrmCustomerName(selectedConversation.customerName || "");
      setCrmCustomerPhone(selectedConversation.customerPhone || "");
      setShowCRMPanel(true);
      return;
    }

    if (!selectedConversation.customerPhone) {
      toast.error("Telefone do cliente nao encontrado");
      return;
    }

    try {
      const result = await ensureCustomerMutation.mutateAsync({
        phone: selectedConversation.customerPhone,
        name: selectedConversation.customerName || undefined,
      });

      const id = Number((result as any)?.id ?? (result as any)?.customer?.id);
      if (!Number.isFinite(id) || id <= 0) {
        toast.error("Nao foi possivel vincular o cliente ao CRM");
        return;
      }

      setCrmCustomerId(id);
      setCrmCustomerName(selectedConversation.customerName || "");
      setCrmCustomerPhone(selectedConversation.customerPhone || "");

      // Persist link on conversation so it stays after refresh
      try {
        await linkCustomerMutation.mutateAsync({
          conversationId: selectedConversation.id,
          customerId: id,
          customerName: selectedConversation.customerName || undefined,
          customerPhone: selectedConversation.customerPhone || undefined,
        });
        refetchConversations();
      } catch {
        // ignore
      }

      setShowCRMPanel(true);
    } catch (e: unknown) {
      toast.error(e?.message || "Nao foi possivel abrir o CRM");
    }
  };

  // Botões de ação do composer — reusei na versão mobile (embaixo da barra de texto, estilo WhatsApp/Telegram) ou na desktop
  const composerActions = (
    <>
      <input
        type="file"
        id="file-upload-agent"
        className="hidden"
        accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.zip,.rar,.webp"
        onChange={handleFileSelect}
      />
      <Button
        variant="outline"
        size="icon"
        onClick={() =>
          document.getElementById("file-upload-agent")?.click()
        }
        title="Anexar arquivo (imagens, vídeos, documentos)"
      >
        <Paperclip className="w-4 h-4" />
      </Button>

      <Button
        variant="outline"
        size="icon"
        onClick={() => setShowStickerPicker(!showStickerPicker)}
        title="Figurinhas"
        className={showStickerPicker ? "bg-blue-50" : ""}
      >
        <Smile className="w-4 h-4" />
      </Button>
      {showStickerPicker && (
        <div className="absolute bottom-12 left-0 z-50 w-64 p-2 bg-white border border-gray-200 rounded-lg shadow-xl">
          <div className="text-xs text-gray-500 mb-2">Figurinhas</div>
          <div className="grid grid-cols-4 gap-1">
            {stickers.map(sticker => (
              <button
                key={sticker.id}
                onClick={() => handleStickerSelect(sticker)}
                className="p-1 hover:bg-gray-100 rounded"
                title={sticker.name}
              >
                <img src={sticker.url} alt={sticker.name} className="w-6 h-6" onError={(e) => { (e.currentTarget as HTMLImageElement).src = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNCIgaGVpZ2h0PSIyNCIgdmlld0JveD0iMCAwIDI0IDI0Ij48cmVjdCB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIiBmaWxsPSIjZ2JnIi8+PC9zdmc+'; }} />
              </button>
            ))}
          </div>
          <button
            onClick={() => setShowStickerPicker(false)}
            className="w-full text-xs text-gray-500 mt-1 hover:text-gray-700"
          >
            Fechar
          </button>
        </div>
      )}

      <Button
        variant="outline"
        size="icon"
        onClick={() => {
          if (audioRecording) {
            stopAudioRecording();
          } else {
            startAudioRecording();
          }
        }}
        title={audioRecording ? "Parar gravação de áudio" : "Gravar mensagem de áudio"}
        className={audioRecording ? "bg-red-50 text-red-600" : ""}
      >
        {audioRecording ? (
          <div className="w-4 h-4 rounded-full bg-red-500 animate-pulse" />
        ) : (
          <Mic className="w-4 h-4" />
        )}
      </Button>
      {audioRecording && (
        <div className="flex items-center gap-2 px-2 py-1 bg-red-50 rounded text-xs text-red-600">
          <div className="w-1 h-1 rounded-full bg-red-500 animate-pulse" />
          <span>Gravando...</span>
        </div>
      )}
      {showAudioRecorder && audioUrl && (
        <div className="flex items-center gap-2 px-3 py-2 bg-gray-50 rounded-lg border border-gray-200">
          <audio
            src={audioUrl}
            className="w-24"
            controls
            style={{ display: "block" }}
          />
          <Button variant="outline" size="sm" onClick={sendAudioMessage}>
            Enviar áudio
          </Button>
          <Button variant="ghost" size="sm" onClick={cancelAudioRecording}>
            Cancelar
          </Button>
        </div>
      )}

      <Button
        variant="outline"
        size="icon"
        onClick={() => setShowQuickReplies(true)}
        title="Respostas Rápidas"
      >
        <MessageSquare className="w-4 h-4" />
      </Button>

      <div className="relative" ref={emojiPickerRef}>
        <Button
          variant="outline"
          size="icon"
          onClick={() => setShowEmojiPicker(!showEmojiPicker)}
          title="Emojis"
        >
          <Smile className="w-4 h-4" />
        </Button>
        {showEmojiPicker && (
          <div className="absolute bottom-12 right-0 z-50">
            <EmojiPicker
              onEmojiClick={handleEmojiClick}
              width={350}
              height={400}
            />
          </div>
        )}
      </div>
    </>
  );

  return (
    <>
      {/* PDF Preview Modal - deve estar no topo para z-index correto */}
      <PDFPreview
        open={pdfPreview.open}
        onOpenChange={(open) => {
          // Prevenir fechamento imediato após abrir
          if (!open && pdfPreviewJustOpened.current) {
            pdfPreviewJustOpened.current = false;
            return;
          }
          setPdfPreview({ ...pdfPreview, open });
        }}
        url={pdfPreview.url || ""}
        fileName={pdfPreview.fileName}
        messageId={pdfPreview.messageId}
        fileType={pdfPreview.fileType}
      />

      <AgentTopBar />
      <div className="h-[calc(100vh-56px)] md:h-[calc(100vh-64px)] bg-gray-50 flex flex-col md:flex-row">
        {/* Lista de Conversas */}
        <div className={isMobile && selectedConversationId ? "hidden" : "w-full md:w-96 bg-white border-r border-gray-200 flex flex-col"}>
          <div className="p-4 border-b border-gray-200 space-y-3">
            <div>
              <div>
                <h2 className="text-lg font-semibold text-gray-900">
                  Conversas Ativas
                </h2>
                <p className="text-sm text-gray-500">
                  {filteredConversations.length} de {conversations?.length || 0}{" "}
                  atendimentos
                </p>
              </div>
            </div>

            {/* Campo de Busca */}
            <div className="relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-gray-400" />
              <input
                type="text"
                placeholder="Buscar por nome, telefone..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
              />
            </div>

            {/* Filtros */}
            <div className="flex gap-2">
              <select
                value={channelFilter}
                onChange={e => setChannelFilter(e.target.value)}
                className="flex-1 px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
              >
                <option value="all">Todos os canais</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="instagram">Instagram</option>
              </select>
            </div>

            {/* Botões de Ação */}
            <div className="flex gap-2">
              {/* Ordenação */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="flex-1">
                    <ArrowDownUp className="w-4 h-4 mr-2" />
                    Ordenar
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-80">
                  {sortOptions.map(option => (
                    <DropdownMenuItem
                      key={option.value}
                      onClick={() => setSortOrder(option.value)}
                      className={
                        sortOrder === option.value
                          ? "bg-blue-50 text-blue-600"
                          : ""
                      }
                    >
                      {sortOrder === option.value && "✓ "}
                      {option.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>

              {/* Botão Nova que abre modal de opções */}
              <Button
                variant="outline"
                size="sm"
                className="flex-1"
                onClick={() => setShowNewOptionsModal(true)}
              >
                <Plus className="w-4 h-4 mr-2" />
                Nova
              </Button>

              {/* Puxar Atendimento */}
              <Button
                variant="outline"
                size="sm"
                className="flex-1"
                onClick={() => setShowPullConversation(true)}
              >
                <Inbox className="w-4 h-4 mr-2" />
                Puxar
              </Button>

              {/* Silenciar Notificações */}
              <Button
                variant="outline"
                size="sm"
                onClick={() => setNotificationsMuted(!notificationsMuted)}
                title={
                  notificationsMuted
                    ? "Ativar notificações"
                    : "Silenciar notificações"
                }
              >
                {notificationsMuted ? (
                  <BellOff className="w-4 h-4 text-gray-500" />
                ) : (
                  <Bell className="w-4 h-4 text-blue-600" />
                )}
              </Button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto">
            {loadingConversations ? (
              <div className="p-4 text-center text-gray-500">Carregando...</div>
            ) : filteredConversations && filteredConversations.length > 0 ? (
              filteredConversations.map(conv => (
                <button
                  key={conv.id}
                  onClick={() => handleSelectConversation(Number(conv.id))}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setCtxMenu({ id: conv.id, x: e.clientX + 12, y: e.clientY + 12 });
                  }}
                  className={`w-full p-4 border-b border-gray-100 hover:bg-gray-50 transition-colors text-left ${
                    selectedConversationId === Number(conv.id)
                      ? "bg-blue-50 border-l-4 border-l-blue-500"
                      : conv.unreadCount > 0 
                        ? "bg-orange-50 border-l-4 border-l-orange-400"
                        : ""
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <Avatar className="w-10 h-10 flex-shrink-0">
                      {conv.customerAvatar ? (
                        <AvatarImage
                          src={getImageSrc(conv.customerAvatar)}
                          alt={conv.customerName || "Contato"}
                        />
                      ) : null}
                      <AvatarFallback className="bg-gradient-to-br from-blue-500 to-purple-500 text-white">
                        <User className="w-5 h-5" />
                      </AvatarFallback>
                    </Avatar>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between mb-1">
                        <h3 className={`font-semibold truncate ${conv.unreadCount > 0 ? 'text-gray-900' : 'text-gray-700'}`}>
                          {conv.customerName}
                        </h3>
                        <div className="flex items-center gap-1">
                          {(unreadInternalMap.get(Number(conv.id)) || 0) > 0 && (
                            <span
                              className="inline-flex items-center gap-0.5 rounded-full bg-purple-100 px-1.5 py-0.5 text-[11px] font-bold text-purple-700"
                              title="Sussurro do admin não lido"
                            >
                              <MessageSquare className="h-3 w-3" />
                              {unreadInternalMap.get(Number(conv.id))}
                            </span>
                          )}
                          {conv.unreadCount > 0 && (
                            <span className="bg-red-500 text-white text-xs font-bold min-w-[20px] h-5 flex items-center justify-center px-1.5 rounded-full animate-pulse">
                              {conv.unreadCount > 99 ? '99+' : conv.unreadCount}
                            </span>
                          )}
                        </div>
                      </div>
                      <p className="text-sm text-gray-600 truncate">
                        {conv.lastMessagePreview}
                      </p>
                      <div className="flex items-center gap-2 mt-1">
                        {/* Badge de tempo */}
                        {(() => {
                          const badge = getTimeBadge(conv.lastMessageAt);
                          return (
                            <span
                              className={`text-xs px-2 py-0.5 rounded-full ${badge.color}`}
                            >
                              {badge.text}
                            </span>
                          );
                        })()}

                        {/* Badge de canal */}
                        <span className="text-xs text-gray-500">
                          {conv.channel === "whatsapp"
                            ? "📱 WhatsApp"
                            : "📷 Instagram"}
                        </span>
                        <Clock className="w-3 h-3 text-gray-400" />
                        <span className="text-xs text-gray-500">
                          {formatDistanceToNow(new Date(conv.lastMessageAt), {
                            addSuffix: true,
                            locale: ptBR,
                          })}
                        </span>
                      </div>
                    </div>
                  </div>
                </button>
              ))
            ) : (
              <div className="p-8 text-center">
                <MessageSquare className="w-12 h-12 text-gray-300 mx-auto mb-3" />
                <p className="text-gray-500">Nenhuma conversa ativa</p>
              </div>
            )}

            {/* Menu de contexto (botão direito) — Marcar como não lida */}
            {ctxMenu && (
              <div
                className="fixed z-50 min-w-[190px] bg-white rounded-lg shadow-lg border border-gray-200 py-1"
                style={{ left: Math.min(ctxMenu.x, window.innerWidth - 210), top: Math.min(ctxMenu.y, window.innerHeight - 120) }}
                onMouseDown={(e) => { e.stopPropagation(); }}
                onClick={(e) => { e.stopPropagation(); }}
              >
                <button
                  className="w-full text-left px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 flex items-center gap-2"
                  onClick={() => handleMarkAsUnread(ctxMenu.id)}
                >
                  <Mail className="w-4 h-4" />
                  Marcar como não lida
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Área de Chat */}
        <div className={isMobile && !selectedConversationId ? "hidden" : "flex-1 flex flex-col"}>
          {selectedConversation ? (
            <>
              {/* Header do Chat */}
              <div className="bg-white border-b border-gray-200 p-3 md:p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {isMobile && (
                    <Button variant="ghost" size="icon" className="mr-1 shrink-0" onClick={handleBackToList} title="Voltar para a lista">
                      <ChevronLeft className="w-5 h-5" />
                    </Button>
                  )}
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <Avatar className="w-9 md:w-10 h-9 md:h-10 shrink-0">
                      {selectedConversation?.customerAvatar ? (
                        <AvatarImage
                          src={getImageSrc(selectedConversation.customerAvatar)}
                          alt={selectedConversation.customerName || "Contato"}
                        />
                      ) : null}
                      <AvatarFallback className="bg-gradient-to-br from-blue-500 to-purple-500 text-white">
                        <User className="w-5 h-5" />
                      </AvatarFallback>
                    </Avatar>
                    <div className="min-w-0">
                      <h3 className="truncate font-semibold text-gray-900 text-sm md:text-base">
                        {selectedConversation.customerName}
                      </h3>
                      <p className="truncate text-xs md:text-sm text-gray-500">
                        {selectedConversation.customerPhone}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1 md:gap-2 [&>button]:min-h-[44px] [&>button]:min-w-[44px] [&>button]:shrink-0">
                    <Button
                      variant="ghost"
                      size="icon"
                      title="Buscar mensagens"
                      onClick={() => setShowMessageSearch(prev => !prev)}
                    >
                      <Search className="w-4 h-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      title="Midias"
                      onClick={() => setShowMediaDialog(true)}
                    >
                      <ImageIcon className="w-4 h-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      title="Convidados"
                      onClick={handleCreateConference}
                    >
                      <Video className="w-4 h-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      title="Transferir chat"
                      onClick={() => setShowTransferDialog(true)}
                    >
                      <ArrowRightLeft className="w-4 h-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      title="CRM"
                      onClick={handleOpenCRM}
                      disabled={ensureCustomerMutation.isPending}
                    >
                      <Tag className="w-4 h-4 text-purple-600" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      title="Encerrar chat"
                      onClick={() => setShowCloseDialog(true)}
                    >
                      <XCircle className="w-4 h-4 text-red-500" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      title="Excluir tudo"
                      onClick={() => setShowDeleteDialog(true)}
                    >
                      <Trash2 className="w-4 h-4 text-gray-400 hover:text-red-500" />
                    </Button>
                  </div>
                </div>
                {showMessageSearch ? (
                  <div className="mt-3">
                    <Input
                      placeholder="Buscar nas mensagens..."
                      value={messageSearchQuery}
                      onChange={e => setMessageSearchQuery(e.target.value)}
                    />
                  </div>
                ) : null}
              </div>

              {/* Sussurros do Admin (mensagens internas) */}
              {internalMessages && internalMessages.length > 0 && (
                <div className="border-b border-purple-200 bg-purple-50">
                  <button
                    type="button"
                    onClick={() => setShowInternalMessages(prev => !prev)}
                    className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left transition-colors hover:bg-purple-100/70"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <MessageSquare className="h-4 w-4 shrink-0 text-purple-600" />
                      <span className="text-sm font-semibold text-purple-800">
                        Sussurros do Admin
                      </span>
                      <span className="rounded-full bg-purple-600 px-1.5 py-0.5 text-[11px] font-bold text-white">
                        {internalMessages.length}
                      </span>
                      {internalMessages.some(m => !m.readAt) && (
                        <span className="rounded-full bg-purple-100 px-2 py-0.5 text-[11px] font-medium text-purple-700">
                          não lido
                        </span>
                      )}
                    </div>
                    {showInternalMessages ? (
                      <ChevronUp className="h-4 w-4 shrink-0 text-purple-600" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0 text-purple-600" />
                    )}
                  </button>
                  {showInternalMessages && (
                    <div className="max-h-48 space-y-2 overflow-y-auto px-4 pb-3">
                      {internalMessages.map(msg => (
                        <div
                          key={msg.id}
                          className="rounded-lg border border-purple-200 bg-white p-2.5"
                        >
                          <div className="mb-1 flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-purple-700">
                              {msg.senderName || "Admin"}
                            </span>
                            <span className="text-[11px] text-gray-400">
                              {new Date(msg.createdAt).toLocaleString("pt-BR", {
                                day: "2-digit",
                                month: "2-digit",
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                            </span>
                          </div>
                          <p className="whitespace-pre-wrap break-words text-sm text-gray-800">
                            {msg.content}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Mensagens */}
              <div 
                ref={messagesContainerRef}
                onScroll={handleScroll}
                className="flex-1 overflow-y-auto p-6 space-y-4 bg-gray-50"
              >
                {loadingMessages ? (
                  <div className="text-center text-gray-500">
                    Carregando mensagens...
                  </div>
                ) : filteredMessages && filteredMessages.length > 0 ? (
                  filteredMessages.map(msg => (
                    <React.Fragment key={msg.id}>
                      {/* [FEAT] linha fina acima da primeira mensagem de hoje */}
                      {firstTodayMessageId === msg.id ? <TodayDivider /> : null}
                    <div
                      id={firstUnreadMessageId === msg.id ? "first-unread-anchor" : undefined}
                      className={`group flex ${msg.senderType === "agent" ? "justify-end" : "justify-start"} cursor-pointer`}
                      onClick={() => {
                        setSelectedMsgId(selectedMsgId === msg.id ? null : msg.id);
                        // Ao clicar na mensagem, marcar a conversa como lida automaticamente
                        if (selectedConversationId) {
                          fetch(`/api/conversations/${selectedConversationId}/mark-read`, {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                          })
                            .then(() => utils.conversations.list.invalidate())
                            .catch(() => {});
                        }
                      }}
                    >
                      <div
                        className={`relative max-w-[70%] rounded-2xl p-3.5 shadow-md ${
                          msg.senderType === "agent"
                            ? "bg-gradient-to-br from-blue-500 to-blue-600 text-white shadow-blue-200/40"
                            : "bg-white text-gray-900 border border-gray-200/60 shadow-gray-200/50"
                        }`}
                      >
                        {/* Delete options - aparece ao clicar no ícone de lixeira */}
                        {msg.senderType === "agent" && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              const rect = e.currentTarget.getBoundingClientRect();
                              handleShowDeleteOptions(msg.id, rect.bottom + 6, rect.left);
                            }}
                            className={`absolute -top-2 ${msg.senderType === "agent" ? "-left-2" : "-right-2"} w-6 h-6 bg-red-500 text-white rounded-full flex items-center justify-center ${selectedMsgId === msg.id ? "opacity-100" : "opacity-0 pointer-events-none hidden"} transition-opacity hover:bg-red-600 z-10`}
                            title="Excluir mensagem"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                        {/* Reply button - appears on hover */}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                              setReplyToMsg({ 
                                id: msg.id, 
                                externalId: msg.externalId || undefined,
                                content: msg.content || "" 
                              });
                          }}
                          className={`absolute -top-2 ${msg.senderType === "agent" ? "-left-18" : "-right-18"} w-6 h-6 bg-green-500 text-white rounded-full flex items-center justify-center ${selectedMsgId === msg.id ? "opacity-100" : "opacity-0 pointer-events-none hidden"} transition-opacity hover:bg-green-600 z-10`}
                          title="Responder mensagem"
                        >
                          <CornerUpLeft className="w-3 h-3" />
                        </button>
                        {/* Forward button - appears on hover */}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setForwardMessageId(msg.id);
                            setShowForwardDialog(true);
                          }}
                          className={`absolute -top-2 ${msg.senderType === "agent" ? "-left-10" : "-right-10"} w-6 h-6 bg-blue-500 text-white rounded-full flex items-center justify-center ${selectedMsgId === msg.id ? "opacity-100" : "opacity-0 pointer-events-none hidden"} transition-opacity hover:bg-blue-600 z-10`}
                          title="Encaminhar mensagem"
                          disabled={forwardMessageMutation.isPending}
                        >
                          <Send className="w-3 h-3" />
                        </button>
                        {/* Reaction button - reações estilo WhatsApp */}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            const current = getReactionEmoji(msg.id);
                            if (current) {
                              // Remover reação atual
                              setMessageReactions(prev => {
                                const next = { ...prev };
                                delete next[msg.id];
                                return next;
                              });
                              return;
                            }
                            // Abrir seletor de reações (dropdown simples)
                            const reactions = ["👍", "❤️", "😂", "😮", "😢", "🙏", "👏"];
                            const btnRect = e.currentTarget.getBoundingClientRect();
                            // Criar dropdown flutuante de reações
                            const pickerEl = document.createElement("div");
                            pickerEl.className = "z-50 flex gap-1 bg-white border border-gray-200 rounded-full p-1 shadow-xl";
                            pickerEl.style.position = "fixed";
                            pickerEl.style.top = `${btnRect.bottom + 6}px`;
                            pickerEl.style.left = `${btnRect.left + btnRect.width / 2 - 80}px`;
                            pickerEl.innerHTML = reactions.map(emo => {
                              const isCurrent = current === emo;
                              return `<button data-emoji="${emo}" class="text-xl hover:scale-125 transition-transform p-1 rounded ${isCurrent ? "bg-blue-100" : ""}" title="${emo}">${emo}</button>`;
                            }).join("");
                            pickerEl.onclick = (e2) => {
                              e2.stopPropagation();
                              const btn = e2.target.closest("button");
                              if (btn && btn.getAttribute("data-emoji")) {
                                const emoji = btn.getAttribute("data-emoji")!;
                                handleReactionSelect(msg.id, emoji);
                              }
                              pickerEl.remove();
                            };
                            document.body.appendChild(pickerEl);
                            setTimeout(() => pickerEl.remove(), 5000);
                          }}
                          className={`absolute -top-2 ${msg.senderType === "agent" ? "-left-26" : "-right-26"} w-6 h-6 bg-yellow-400 text-white rounded-full flex items-center justify-center ${selectedMsgId === msg.id ? "opacity-100" : "opacity-0 pointer-events-none hidden"} transition-opacity hover:bg-yellow-500 z-10`}
                          title="Reagir"
                        >
                          <Smile className="w-3 h-3" />
                        </button>
                        {/* Edição de mensagem (apenas para agente) */}
                        {msg.senderType === "agent" && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleEditMessage(msg.id, msg.content || "");
                            }}
                            className={`absolute -top-2 ${msg.senderType === "agent" ? "-left-34" : "-right-34"} w-6 h-6 bg-blue-500 text-white rounded-full flex items-center justify-center ${selectedMsgId === msg.id ? "opacity-100" : "opacity-0 pointer-events-none hidden"} transition-opacity hover:bg-blue-600 z-10`}
                            title="Editar mensagem"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                        )}
                        {/* Nome do remetente */}
                        <p className="text-xs font-bold mb-1 text-black">
                          {msg.senderName || (msg.senderType === "agent" ? "Atendente" : "Cliente")}
                        </p>
                        {/* Quoted/Reply message indicator */}
                        {(msg as any).replyToExternalId && (
                          <div className="mb-2 p-2 bg-green-50 border-l-3 border-green-500 rounded-r text-sm">
                            <p className="text-xs text-green-700 font-medium mb-0.5">Respondendo a:</p>
                            <p className="text-sm text-gray-700 line-clamp-1">
                              {((msg as any).replyToContent || "").length > 100 
                                ? ((msg as any).replyToContent || "Mensagem citada").substring(0, 100) + "..."
                                : ((msg as any).replyToContent || "Mensagem citada")}
                            </p>
                          </div>
                        )}
                        {msg.content?.includes("📤") && (
          <div className="text-[11px] italic text-gray-400 select-none mb-1">→ Encaminhado</div>
        )}
        {msg.content && msg.content !== "null" && (
                          <p className="text-sm">{renderContentWithLinks(msg.content?.includes("📤") ? msg.content.split(String.fromCharCode(10)).slice(1).join(String.fromCharCode(10)).replace(/^💬 /, "").trim() : (msg.content.split(String.fromCharCode(10))[0] && msg.content.startsWith("*") ? msg.content.split(String.fromCharCode(10)).slice(1).join(String.fromCharCode(10)) : msg.content))}</p>
                        )}
                        {getReactionEmoji(msg.id) && (
                          <div className="mt-1 text-lg leading-none">
                            <span className="inline-flex items-center gap-1 bg-gray-100 border border-gray-200 rounded-full px-2 py-0.5 text-sm animate-bounce">
                              {getReactionEmoji(msg.id)}
                            </span>
                          </div>
                        )}
                        {msg.fileUrl && (
                          <div className="mt-2">
                            <MessageMedia
                              fileUrl={msg.fileUrl}
                              fileType={msg.fileType}
                              fileName={msg.fileName}
                              fileSize={msg.fileSize}
                              messageId={msg.id}
                              onImageClick={() => handleImageClick(msg.id)}
                              onDocumentClick={() => {
                                setPdfPreview({
                                  open: true,
                                  url: msg.fileUrl,
                                  fileName: msg.fileName || undefined,
                                  messageId: msg.id,
                                  fileType: msg.fileType || undefined,
                                });
                              }}
                              isAgent={msg.senderType === "agent"}
                            />
                          </div>
                        )}
                        <span
                          className={`text-xs mt-1 block ${
                            msg.senderType === "agent"
                              ? "text-blue-100"
                              : "text-gray-500"
                          }`}
                        >
                          {formatDistanceToNow(new Date(msg.createdAt), {
                            addSuffix: true,
                            locale: ptBR,
                          })}
                          {msg.senderType === "agent" && (
                            <span className="ml-1">
                              {(msg as any).readAt ? (
                                <span className="text-blue-200">✓✓</span>
                              ) : (
                                <span className="text-blue-100">✓</span>
                              )}
                            </span>
                          )}
                        </span>
                      </div>
                    </div>
                    </React.Fragment>
                  ))
                ) : messageSearchQuery ? (
                  <div className="text-center text-gray-500">
                    Nenhuma mensagem encontrada
                  </div>
                ) : (
                  <div className="text-center text-gray-500">
                    Nenhuma mensagem ainda
                  </div>
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Input de Mensagem */}
              {replyToMsg && (
                <div className="flex items-center gap-2 px-3 py-2 bg-green-50 border-l-4 border-green-500 rounded text-sm">
                  <CornerUpLeft className="w-4 h-4 text-green-600 shrink-0" />
                  <span className="text-green-800 truncate flex-1">Respondendo: {replyToMsg.content}</span>
                  <button
                    onClick={() => setReplyToMsg(null)}
                    className="text-green-600 hover:text-green-800 shrink-0"
                    title="Cancelar resposta"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              <div className="bg-white border-t border-gray-200 p-3 md:p-4">
                {/* File Preview */}
                {selectedFile && (
                  <div className="mb-3 p-3 bg-gray-50 rounded-lg border border-gray-200">
                    <div className="flex items-center gap-3">
                      {filePreview ? (
                        <img
                          src={filePreview}
                          alt="Preview"
                          className="w-16 h-16 object-cover rounded"
                        />
                      ) : selectedFile.type?.startsWith?.("video/") ? (
                        <div className="w-16 h-16 bg-purple-100 rounded flex items-center justify-center">
                          <Video className="w-8 h-8 text-purple-500" />
                        </div>
                      ) : selectedFile.type === "application/pdf" ? (
                        <div className="w-16 h-16 bg-red-100 rounded flex items-center justify-center">
                          <FileText className="w-8 h-8 text-red-500" />
                        </div>
                      ) : (
                        <div className="w-16 h-16 bg-gray-200 rounded flex items-center justify-center">
                          <FileText className="w-8 h-8 text-gray-500" />
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">
                          {selectedFile.name}
                        </p>
                        <p className="text-xs text-gray-500">
                          {selectedFile.type || "Arquivo"} •{" "}
                          {(selectedFile.size / 1024 / 1024).toFixed(2)} MB
                        </p>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={handleRemoveFile}
                        className="text-gray-500 hover:text-red-600"
                      >
                        <X className="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                )}

                {isMobile ? (
                  <>
                    {/* Barra de texto — digitação e Enviar juntos (estilo WhatsApp/Telegram) */}
                    <div className="flex items-center gap-1.5">
                      <Textarea
                        value={message}
                        onChange={e => {
                          const value = e.target.value;
                          setMessage(value);
                          if (selectedConversationId != null) {
                            messageDraftsRef.current[String(selectedConversationId)] = value;
                          }
                        }}
                        onKeyDown={e => {
                          if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            handleSendMessage();
                          }
                        }}
                        placeholder="Digite sua mensagem... (Enter para enviar)"
                        className="flex-1 min-w-[120px] min-h-[44px] max-h-40 resize-none rounded-lg border border-gray-200 px-3 py-2.5 text-sm focus:ring-2 focus:ring-blue-500"
                        rows={1}
                      />
                      <Button
                        onClick={handleSendMessage}
                        disabled={!message.trim() && !selectedFile}
                        className="min-h-[48px] px-4 md:px-6"
                      >
                        <Send className="w-4 h-4 mr-2" />
                        Enviar
                      </Button>
                    </div>
                    {/* Botões de ação ficam embaixo da barra de texto na mobile */}
                    {composerActions}
                  </>
                ) : (
                  <div className="flex flex-nowrap items-center gap-1.5 md:gap-2">
                    {composerActions}
                    <Textarea
                      value={message}
                      onChange={e => {
                        const value = e.target.value;
                        setMessage(value);
                        if (selectedConversationId != null) {
                          messageDraftsRef.current[String(selectedConversationId)] = value;
                        }
                      }}
                      onKeyDown={e => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          handleSendMessage();
                        }
                      }}
                      placeholder="Digite sua mensagem... (Enter para enviar, Shift+Enter para nova linha)"
                      className="flex-1 min-w-[120px] min-h-[44px] max-h-40 resize-none rounded-lg border border-gray-200 px-3 py-2.5 text-sm focus:ring-2 focus:ring-blue-500"
                      rows={1}
                    />
                    <Button
                      onClick={handleSendMessage}
                      disabled={!message.trim() && !selectedFile}
                      className="min-h-[44px] px-4 md:px-6"
                    >
                      <Send className="w-4 h-4 mr-2" />
                      Enviar
                    </Button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center bg-gray-50">
              <div className="text-center">
                <MessageSquare className="w-16 h-16 text-gray-300 mx-auto mb-4" />
                <h3 className="text-lg font-semibold text-gray-900 mb-2">
                  Selecione uma conversa
                </h3>
                <p className="text-gray-500">
                  Escolha uma conversa à esquerda para começar a atender
                </p>
              </div>
            </div>
          )}
        </div>

        <Dialog open={showMediaDialog} onOpenChange={setShowMediaDialog}>
          <DialogContent className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>Midias compartilhadas</DialogTitle>
              <DialogDescription>
                Arquivos enviados nesta conversa
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3 max-h-[60vh] overflow-y-auto">
              {mediaItems.length === 0 ? (
                <div className="text-sm text-gray-500">
                  Nenhuma midia encontrada.
                </div>
              ) : (
                mediaItems.map(item => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 border border-gray-200 rounded-lg p-3"
                  >
                    <div className="flex items-center gap-3">
                      {getMimeType(item.fileUrl, item.fileType)?.startsWith?.(
                        "image/"
                      ) && item.fileUrl ? (
                        <img
                          src={item.fileUrl}
                          alt={item.fileName || "midia"}
                          className="w-16 h-16 object-cover rounded"
                        />
                      ) : (
                        <div className="w-16 h-16 bg-gray-100 rounded flex items-center justify-center">
                          <ImageIcon className="w-6 h-6 text-gray-500" />
                        </div>
                      )}
                      <div>
                        <p className="text-sm font-medium">
                          {item.fileName || item.content || "Midia"}
                        </p>
                        <p className="text-xs text-gray-500">
                          {item.fileType || "arquivo"}
                        </p>
                      </div>
                    </div>
                    {item.fileUrl ? (
                      <a
                        className="text-sm text-blue-600 hover:underline"
                        href={item.fileUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Abrir
                      </a>
                    ) : null}
                  </div>
                ))
              )}
            </div>
          </DialogContent>
        </Dialog>

        <Dialog
          open={showConferenceDialog}
          onOpenChange={setShowConferenceDialog}
        >
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>Convidados</DialogTitle>
              <DialogDescription>
                Crie uma sala temporaria e compartilhe o link
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <Input value={conferenceLink} readOnly />
              <div className="flex gap-2">
                <Button
                  onClick={async () => {
                    await navigator.clipboard.writeText(conferenceLink);
                    toast.success("Link copiado");
                  }}
                >
                  Copiar link
                </Button>
                <Button variant="outline" asChild>
                  <a href={conferenceLink} target="_blank" rel="noreferrer">
                    Abrir sala
                  </a>
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        <Dialog open={showTransferDialog} onOpenChange={setShowTransferDialog}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Transferir chat</DialogTitle>
              <DialogDescription>
                Selecione um agente logado para transferir
              </DialogDescription>
            </DialogHeader>
            <Select value={transferAgentId} onValueChange={setTransferAgentId}>
              <SelectTrigger>
                <SelectValue placeholder="Selecione um agente" />
              </SelectTrigger>
              <SelectContent>
                {loggedAgents && loggedAgents.length > 0 ? (
                  loggedAgents.map(agent => (
                    <SelectItem key={agent.id} value={String(agent.id)}>
                      {agent.name || `Agente ${agent.id}`}
                    </SelectItem>
                  ))
                ) : (
                  <SelectItem value="none" disabled>
                    Nenhum agente logado
                  </SelectItem>
                )}
              </SelectContent>
            </Select>
            <DialogFooter>
              <Button
                onClick={() => {
                  if (
                    !transferAgentId ||
                    transferAgentId === "none" ||
                    !selectedConversationId
                  ) {
                    toast.error("Selecione um agente");
                    return;
                  }
                  transferConversationMutation.mutate({
                    conversationId: selectedConversationId,
                    agentId: Number(transferAgentId),
                  });
                }}
                disabled={transferConversationMutation.isPending}
              >
                Transferir
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Excluir Conversa Permanentemente?</DialogTitle>
              <DialogDescription>
                Esta acao nao pode ser desfeita. Isso removera todas as mensagens, midias e o historico desta conversa do sistema.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="gap-2">
              <Button variant="outline" onClick={() => setShowDeleteDialog(false)}>
                Cancelar
              </Button>
              <Button 
                variant="destructive" 
                onClick={() => {
                  if (selectedConversationId) {
                    deleteConversationMutation.mutate({ id: selectedConversationId });
                    setShowDeleteDialog(false);
                  }
                }}
                disabled={deleteConversationMutation.isPending}
              >
                {deleteConversationMutation.isPending ? "Excluindo..." : "Excluir Permanentemente"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={showCloseDialog} onOpenChange={setShowCloseDialog}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Encerrar chat</DialogTitle>
              <DialogDescription>Escolha o motivo e confirme</DialogDescription>
            </DialogHeader>
            <Select value={closeReason} onValueChange={setCloseReason}>
              <SelectTrigger>
                <SelectValue placeholder="Motivo" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="venda">Venda</SelectItem>
                <SelectItem value="orcamento">Orcamento</SelectItem>
                <SelectItem value="conversa_anterior">
                  Conversa anterior
                </SelectItem>
                <SelectItem value="engano">Engano</SelectItem>
              </SelectContent>
            </Select>
            <DialogFooter>
              <Button
                variant="destructive"
                onClick={() => {
                  if (!selectedConversationId) return;
                  closeConversationMutation.mutate({
                    conversationId: selectedConversationId,
                    reason: closeReason as any,
                  });
                }}
                disabled={closeConversationMutation.isPending || !closeReason}
              >
                Encerrar
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      
        <Dialog open={showCloseAllDialog} onOpenChange={setShowCloseAllDialog}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Encerrar todas as conversas</DialogTitle>
              <DialogDescription>Tem certeza? Esta ação fechará todas as conversas abertas e atribuídas.</DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              <Select value={closeAllReason} onValueChange={setCloseAllReason}>
                <SelectTrigger>
                  <SelectValue placeholder="Motivo do enecerramento" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="venda">Venda</SelectItem>
                  <SelectItem value="orcamento">Orçamento</SelectItem>
                  <SelectItem value="conversa_anterior">Conversa anterior</SelectItem>
                  <SelectItem value="engano">Engano</SelectItem>
                </SelectContent>
              </Select>
              <textarea
                value={closeAllMessage}
                onChange={e => setCloseAllMessage(e.target.value)}
                placeholder="Mensagem de encerramento (opcional)"
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm min-h-[80px]"
              />
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setShowCloseAllDialog(false)}
              >
                Cancelar
              </Button>
              <Button
                variant="destructive"
                onClick={() => closeAllConversationMutation.mutate()}
                disabled={closeAllConversationMutation.isPending || closeAllLoading}
              >
                Encerrar Todas
              </Button>
            </DialogFooter>
                      </DialogContent>
                    </Dialog>

                    <Dialog open={showForwardDialog} onOpenChange={setShowForwardDialog}>
                      <DialogContent className="max-w-md">
                        <DialogHeader>
                          <DialogTitle>Encaminhar mensagem</DialogTitle>
                          <DialogDescription>Escolha o destino para encaminhar a mensagem</DialogDescription>
                        </DialogHeader>
                        
                        {/* Tipo de destino */}
                        <div className="space-y-4">
                          <div>
                            <label className="block text-sm font-medium text-gray-700 mb-2">Encaminhar para</label>
                            <Select value={forwardTargetType} onValueChange={setForwardTargetType}>
                              <SelectTrigger>
                                <SelectValue placeholder="Selecione o tipo de destino" />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="agent">👤 Outro atendente (sussurro interno)</SelectItem>
                                <SelectItem value="customer">📱 Cliente (WhatsApp/Instagram)</SelectItem>
                              </SelectContent>
                            </Select>
                          </div>

                          {/* Destino: Atendente */}
                          {forwardTargetType === "agent" && (
                            <div className="space-y-2 p-3 bg-blue-50 rounded-lg border border-blue-200">
                              <label className="block text-sm font-medium text-gray-700">Atendente destino</label>
                              <Select value={forwardTargetAgentId} onValueChange={setForwardTargetAgentId}>
                                <SelectTrigger>
                                  <SelectValue placeholder="Selecione um atendente" />
                                </SelectTrigger>
                                <SelectContent>
                                  {loggedAgents && loggedAgents.length > 0 ? (
                                    loggedAgents.map(agent => (
                                      <SelectItem key={agent.id} value={String(agent.id)}>
                                        {agent.name || `Agente ${agent.id}`}
                                      </SelectItem>
                                    ))
                                  ) : (
                                    <SelectItem value="none" disabled>
                                      Nenhum atendente logado
                                    </SelectItem>
                                  )}
                                </SelectContent>
                              </Select>
                            </div>
                          )}

                          {/* Destino: Cliente */}
                          {forwardTargetType === "customer" && (
                            <div className="space-y-2 p-3 bg-green-50 rounded-lg border border-green-200">
                              <label className="block text-sm font-medium text-gray-700">Selecionar cliente</label>
                              <div className="relative">
                                <Select
                                  value={forwardTargetCustomerPhone}
                                  onValueChange={setForwardTargetCustomerPhone}
                                >
                                  <SelectTrigger>
                                    <SelectValue placeholder="Digite para buscar ou selecione um cliente recente..." />
                                  </SelectTrigger>
                                  <SelectContent position="popper">
                                    <SelectGroup>
                                      <label className="px-2 py-1.5 text-xs text-gray-500 font-medium">Clientes recentes (últimas interações)</label>
                                      {loadingRecentContacts ? (
                                        <div className="px-2 py-1.5 text-xs text-gray-500">
                                          Carregando...
                                        </div>
                                      ) : recentContacts.length > 0 ? (
                                        recentContacts.map(contact => (
                                          <SelectItem 
                                            key={contact.customerPhone} 
                                            value={contact.customerPhone}
                                          >
                                            <div className="flex items-center gap-2">
                                              <div className="w-8 h-8 bg-gradient-to-br from-blue-500 to-purple-500 rounded-full flex items-center justify-center text-white text-xs font-medium">
                                                {contact.customerName?.charAt(0)?.toUpperCase() || 'C'}
                                              </div>
                                              <div className="flex-1 min-w-0">
                                                <div className="text-sm font-medium truncate">{contact.customerName}</div>
                                                <div className="text-xs text-gray-500 truncate">{contact.customerPhone}</div>
                                              </div>
                                              <span className="text-xs text-gray-400">
                                                {contact.channel === 'whatsapp' ? '📱' : '📷'} {contact.lastMessageAt ? new Date(contact.lastMessageAt).toLocaleDateString('pt-BR') : 'Sem data'}
                                              </span>
                                            </div>
                                          </SelectItem>
                                        ))
                                      ) : (
                                        <div className="px-2 py-1.5 text-xs text-gray-500">
                                          Nenhum cliente recente encontrado
                                        </div>
                                      )}
                                    </SelectGroup>
                                    <SelectSeparator />
                                    <SelectItem value="__manual__">
                                      <div className="flex items-center gap-2 text-blue-600">
                                        <Plus className="w-4 h-4" />
                                        <span>Inserir número manualmente</span>
                                      </div>
                                    </SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                              
                              {/* Input manual quando selecionado "Inserir número manualmente" */}
                              {forwardTargetCustomerPhone === "__manual__" && (
                                <div className="space-y-2 mt-2 p-3 bg-blue-50 rounded-lg border border-blue-200">
                                  <label className="block text-sm font-medium text-gray-700">Telefone do cliente (com DDD)</label>
                                  <Input
                                    type="tel"
                                    placeholder="Ex: 5511999999999"
                                    value={manualPhoneInput}
                                    onChange={e => setManualPhoneInput(e.target.value)}
                                    className="w-full"
                                  />
                                  <label className="block text-sm font-medium text-gray-700 mt-2">Canal</label>
                                  <Select value={forwardTargetProvider} onValueChange={setForwardTargetProvider}>
                                    <SelectTrigger>
                                      <SelectValue placeholder="Selecione o canal" />
                                    </SelectTrigger>
                                    <SelectContent>
                                      <SelectItem value="whatsapp">📱 WhatsApp</SelectItem>
                                      <SelectItem value="instagram">📷 Instagram</SelectItem>
                                    </SelectContent>
                                  </Select>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                        
                        <DialogFooter>
                          <Button
                            variant="destructive"
                            onClick={() => {
                              if (!forwardMessageId) return;
                              
                              if (forwardTargetType === "agent") {
                                if (
                                  !forwardTargetAgentId ||
                                  forwardTargetAgentId === "none"
                                ) {
                                  toast.error("Selecione um atendente");
                                  return;
                                }
                                forwardMessageMutation.mutate({
                                  messageId: forwardMessageId,
                                  targetAgentId: Number(forwardTargetAgentId),
                                });
                              } else if (forwardTargetType === "customer") {
                                if (!forwardTargetCustomerPhone.trim()) {
                                  toast.error("Informe o telefone do cliente");
                                  return;
                                }
                                if (!forwardTargetProvider) {
                                  toast.error("Selecione o canal (WhatsApp/Instagram)");
                                  return;
                                }
                                forwardMessageMutation.mutate({
                                  messageId: forwardMessageId,
                                  targetCustomerPhone: forwardTargetCustomerPhone.replace(/\D/g, ""),
                                  targetProvider: forwardTargetProvider,
                                });
                              }
                            }}
                            disabled={forwardMessageMutation.isPending}
                          >
                            Encaminhar
                          </Button>
                        </DialogFooter>
                      </DialogContent>
                    </Dialog>

                  {showQuickReplies && (
        <QuickRepliesModal
          open={showQuickReplies}
          onClose={() => setShowQuickReplies(false)}
          onSelect={handleQuickReplySelect}
        />
      )}

      {/* Delete options menu (para todos / para mim) */}
      {showDeleteOptions && showDeleteOptions.msgId !== null && (
        <div
          className="fixed z-50 bg-white border border-gray-200 rounded-lg shadow-xl p-2 min-w-[140px]"
          style={{
            top: showDeleteOptions.top,
            left: showDeleteOptions.left,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="text-xs text-gray-500 font-medium mb-1 px-2">Excluir mensagem</div>
          <button
            onClick={handleDeleteForEveryone}
            className="w-full flex items-center gap-2 px-3 py-2 text-left text-red-600 hover:bg-red-50 rounded"
          >
            <Trash2 className="w-4 h-4" />
            <span>Excluir para todos</span>
          </button>
          <button
            onClick={handleDeleteForMe}
            className="w-full flex items-center gap-2 px-3 py-2 text-left text-gray-700 hover:bg-gray-50 rounded border-t border-gray-100"
          >
            <X className="w-4 h-4" />
            <span>Excluir para mim</span>
          </button>
        </div>
      )}

      {/* Edit message overlay */}
      {editedMessageId !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm" onClick={cancelEditMessage}>
          <div className="bg-white rounded-lg p-4 w-full max-w-md shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between items-center mb-3">
              <h3 className="font-semibold text-gray-900">Editar mensagem</h3>
              <button onClick={cancelEditMessage} className="text-gray-500 hover:text-gray-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <Textarea
              value={editMessageText}
              onChange={e => setEditMessageText(e.target.value)}
              className="w-full mb-3"
              rows={3}
              placeholder="Digite o texto editado..."
            />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={cancelEditMessage}>Cancelar</Button>
              <Button onClick={saveEditMessage} disabled={!editMessageText.trim()}>Salvar</Button>
            </div>
          </div>
        </div>
      )}

      <NewConversationModal
        open={showNewConversation}
        onOpenChange={setShowNewConversation}
        onSuccess={(conversationId) => {
          refetchConversations();
          // Selecionar automaticamente a conversa criada/reaberta
          if (conversationId) {
            setSelectedConversationId(conversationId);
            sessionStorage.setItem('selectedConversationId', String(conversationId));
          }
        }}
      />

      <PullConversationModal
        open={showPullConversation}
        onOpenChange={setShowPullConversation}
        onSuccess={refetchConversations}
      />

      {/* Modal de Opções "Nova" */}
      <Dialog open={showNewOptionsModal} onOpenChange={setShowNewOptionsModal}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Nova</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <button
              onClick={() => {
                setShowNewOptionsModal(false);
                setShowNewConversation(true);
              }}
              className="flex items-center gap-3 w-full p-3 hover:bg-gray-50 rounded-lg text-left"
            >
              <div className="w-10 h-10 bg-blue-100 rounded-full flex items-center justify-center">
                <Keyboard className="w-5 h-5 text-blue-600" />
              </div>
              <div>
                <div className="font-medium text-gray-900">Digitar número / email</div>
                <div className="text-sm text-gray-500">Iniciar conversa com novo contato</div>
              </div>
            </button>
            <button
              onClick={() => {
                setShowNewOptionsModal(false);
                setShowNewConversation(true);
              }}
              className="flex items-center gap-3 w-full p-3 hover:bg-gray-50 rounded-lg text-left"
            >
              <div className="w-10 h-10 bg-blue-100 rounded-full flex items-center justify-center">
                <Search className="w-5 h-5 text-blue-600" />
              </div>
              <div>
                <div className="font-medium text-gray-900">Buscar nos contatos</div>
                <div className="text-sm text-gray-500">Encontrar cliente existente</div>
              </div>
            </button>
            <button
              onClick={() => {
                setShowNewOptionsModal(false);
                setShowBroadcastModal(true);
              }}
              className="flex items-center gap-3 w-full p-3 bg-blue-600 hover:bg-blue-700 rounded-lg text-left"
            >
              <div className="w-10 h-10 bg-blue-500 rounded-full flex items-center justify-center">
                <Megaphone className="w-5 h-5 text-white" />
              </div>
              <div>
                <div className="font-medium text-white">Lista de Transmissão</div>
                <div className="text-sm text-blue-100">Enviar mensagem para até 50 contatos</div>
              </div>
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {showCRMPanel && crmCustomerId ? (
        <CRMPanel
          open={showCRMPanel}
          onOpenChange={setShowCRMPanel}
          customerId={crmCustomerId}
          customerName={crmCustomerName}
          customerPhone={crmCustomerPhone}
        />
      ) : null}
      {/* Broadcast List Modal */}
      <Dialog open={showBroadcastModal} onOpenChange={setShowBroadcastModal}>
        <DialogContent className="max-w-4xl h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Lista de Transmissão</DialogTitle>
          </DialogHeader>
          <BroadcastListManager onClose={() => setShowBroadcastModal(false)} />
        </DialogContent>
      </Dialog>

      {/* Image Lightbox */}
      <ImageLightbox
        open={imageLightbox.open}
        onOpenChange={(open) => setImageLightbox({ ...imageLightbox, open })}
        images={imageItems}
        initialIndex={imageLightbox.initialIndex}
      />
    </>
  );
}
// Build fix Sat Feb 28 11:21:28 -03 2026
// Deploy refresh Mon Mar 2 08:05:00 -03 2026
// Force rebuild Wed Mar  4 10:56:06 -03 2026
// Build timestamp: 20260318-191559

/* Mobile adjustments applied */
