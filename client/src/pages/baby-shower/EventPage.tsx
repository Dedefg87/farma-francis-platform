import { useState, useEffect } from "react";
import { useParams } from "wouter";
import { trpc } from "@/lib/trpc";
import {
  Loader2,
  Baby,
  Gift,
  MessageCircle,
  Heart,
  Search,
  Star,
  Cloud,
  X,
  Check,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

interface BabyShowerPackage {
  id: number | string;
  packageName: string;
  description?: string | null;
  price?: string | number | null;
  imageUrl?: string | null;
  sizeLabel?: string | null;
  icon?: string | null;
}

const moneyFormatter = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

function formatMoney(value: unknown): string {
  const amount = Number(value || 0);
  return moneyFormatter.format(Number.isFinite(amount) ? amount : 0);
}

function whatsappDigits(value?: string | null): string {
  let digits = (value || "").replace(/\D/g, "");
  if (!digits) return "";
  if (!digits.startsWith("55")) digits = "55" + digits;
  return digits;
}

const pharmacyWhatsAppNumber = "5531995657081";

export default function EventPage() {
  const { code } = useParams();
  const [showSuccess, setShowSuccess] = useState(false);
  const [selectedImage, setSelectedImage] = useState<{
    url: string;
    name: string;
  } | null>(null);
  const [showMessageModal, setShowMessageModal] = useState(false);
  const [selectedPackage, setSelectedPackage] =
    useState<BabyShowerPackage | null>(null);
  const [guestName, setGuestName] = useState("");
  const [guestMessage, setGuestMessage] = useState("");
  const [confirmationLink, setConfirmationLink] = useState<string | null>(null);

  const { data: eventData, isLoading } =
    trpc.babyShower.getEventByCode.useQuery({ code: code || "" });

  const createPurchaseMutation = trpc.babyShower.createPurchase.useMutation({
    onSuccess: () => {
      toast.success("Presente registrado!");
    },
    onError: err => {
      toast.error("Erro ao registrar: " + err.message);
    },
  });

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-b from-[#E8F4F8] to-[#F0E6F6]">
        <Loader2 className="w-8 h-8 animate-spin text-[#7B68EE]" />
      </div>
    );
  }

  const event = eventData?.event;
  const packages = (eventData?.packages || []) as BabyShowerPackage[];
  const whatsappNumber = whatsappDigits(
    event?.whatsappNumber || eventData?.motherPhone
  );

  const handleWhatsAppRedirect = (pkg: BabyShowerPackage) => {
    setSelectedPackage(pkg);
    setShowMessageModal(true);
    // Limpar campos anteriores
    setGuestName("");
    setGuestMessage("");
  };

  const handleSubmitMessage = () => {
    if (!guestName.trim()) {
      toast.error("Digite seu nome");
      return;
    }
    if (!event?.id) {
      toast.error("Evento não encontrado");
      return;
    }
    if (!selectedPackage) return;
    if (!whatsappDigits(pharmacyWhatsAppNumber)) {
      toast.error("Número da farmácia não configurado");
      return;
    }

    createPurchaseMutation.mutate(
      {
        eventId: event.id,
        packageId: Number(selectedPackage.id),
        guestName: guestName.trim(),
        amountPaid: Number(selectedPackage.price || 0),
        messageToParents: guestMessage.trim() || undefined,
      },
      {
        onSuccess: data => {
          setShowMessageModal(false);
          setSelectedPackage(null);
          // Gerar link de confirmação
          if (data.confirmationToken) {
            const confirmUrl = `${window.location.origin}/api/confirm-payment/${data.confirmationToken}`;
            setConfirmationLink(confirmUrl);
          }
          // Primeiro contato vai à farmácia; após confirmação, o servidor avisa a mãe/família.
          const eventName = event?.eventName || "Chá de Bebê";
          const babyName = event?.babyName;
          const targetName = babyName || eventName;
          const messageText = `Olá! Gostaria de presentear com ${selectedPackage.packageName}${selectedPackage.description ? ` (Contém: ${selectedPackage.description})` : ""} da lista de chá de fraldas do ${targetName}.${guestMessage.trim() ? `\n\nMensagem para os pais:\n${guestMessage.trim()}` : ""}`;
          const whatsappUrl = `https://wa.me/${whatsappDigits(pharmacyWhatsAppNumber)}?text=${encodeURIComponent(messageText)}`;
          window.open(whatsappUrl, "_blank");
          toast.success(
            "Pedido enviado à farmácia! Após confirmação, a mãe será avisada."
          );
        },
        onError: err => {
          toast.error("Erro: " + err.message);
        },
      }
    );
  };

  const displayProducts = packages;

  return (
    <>
      <link
        href="https://fonts.googleapis.com/css2?family=Poppins:wght@300;400;500;600;700&display=swap"
        rel="stylesheet"
      />
      <link
        rel="stylesheet"
        href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css"
      />

      <style>{`
        * { font-family: 'Poppins', sans-serif; }

        .product-card { transition: all 0.3s ease; }
        .product-card:active { transform: scale(0.98); }

        @media (hover: hover) {
          .product-card:hover {
            transform: translateY(-8px);
            box-shadow: 0 20px 40px rgba(123, 104, 238, 0.2);
          }
        }

        .btn-presentear {
          background: linear-gradient(135deg, #25D366, #128C7E);
          transition: all 0.3s ease;
        }

        .btn-presentear:active { transform: scale(0.95); }

        @media (hover: hover) {
          .btn-presentear:hover {
            transform: translateY(-2px);
            box-shadow: 0 8px 20px rgba(37, 211, 102, 0.4);
          }
        }
      `}</style>

      <div className="min-h-screen bg-[#F8F9FA]">
        {/* Header - Mobile Friendly */}
        <header className="bg-white shadow-sm py-2 md:py-4 sticky top-0 z-50">
          <div className="container mx-auto px-3 md:px-4 flex items-center justify-between">
            <img
              src="/logo-farma-francis.jpg"
              alt="Farma Francis"
              className="h-8 md:h-12 w-auto object-contain"
            />
            <nav className="hidden md:flex items-center gap-6">
              <a
                href="#inicio"
                className="text-[#4A5568] hover:text-[#7B68EE] no-underline font-medium"
              >
                Início
              </a>
              <a
                href="#como-funciona"
                className="text-[#4A5568] hover:text-[#7B68EE] no-underline font-medium"
              >
                Como Funciona
              </a>
              <a
                href="#presentes"
                className="text-[#4A5568] hover:text-[#7B68EE] no-underline font-medium"
              >
                Presentes
              </a>
              <a
                href="#contato"
                className="text-[#4A5568] hover:text-[#7B68EE] no-underline font-medium"
              >
                Contato
              </a>
            </nav>
            <a
              href="#presentes"
              className="md:hidden bg-gradient-to-r from-[#7B68EE] to-[#9F7AEA] text-white px-3 py-1.5 rounded-full text-xs font-medium no-underline"
            >
              Presentes
            </a>
          </div>
        </header>

        {/* Hero - Mobile Friendly */}
        <section
          className="relative py-8 md:py-20 bg-gradient-to-b from-[#E8F4F8] via-[#F0E6F6] to-[#F8F9FA] overflow-hidden"
          id="inicio"
        >
          <div className="container mx-auto px-4 text-center relative z-10">
            <div className="text-4xl md:text-6xl mb-2 md:mb-4">🍼</div>
            <h1 className="text-xl md:text-5xl font-bold text-[#2D3748] mb-2 md:mb-3 px-2 leading-tight">
              {event?.eventName || "Chá de Bebê Farma Francis"}
            </h1>
            <h2 className="text-base md:text-2xl text-[#7B68EE] font-medium mb-3 md:mb-4">
              Presenteie com Amor e Praticidade
            </h2>

            {event?.welcomeMessage && (
              <div className="bg-white/80 backdrop-blur-sm rounded-xl md:rounded-2xl p-4 md:p-6 max-w-2xl mx-auto mb-4 md:mb-8 shadow-lg border-2 border-pink-100">
                <div className="flex items-center justify-center gap-2 mb-2">
                  <Heart className="w-4 h-4 text-pink-400" />
                  <span className="text-xs font-medium text-pink-500 uppercase tracking-wide">
                    Mensagem da Mamãe
                  </span>
                  <Heart className="w-4 h-4 text-pink-400" />
                </div>
                <p className="text-[#4A5568] leading-relaxed text-sm md:text-lg italic text-center">
                  "{event.welcomeMessage}"
                </p>
              </div>
            )}

            {!event?.welcomeMessage && (
              <p className="text-[#4A5568] max-w-2xl mx-auto mb-4 md:mb-8 leading-relaxed text-sm md:text-base px-2">
                Uma seleção especial de produtos para acolher o novo membro da
                família. Escolha seu presente e facilitamos a compra pelo
                WhatsApp!
              </p>
            )}

            {event?.expectedDueDate && (
              <p className="text-xs md:text-sm text-[#718096] mb-3 md:mb-6">
                Data prevista:{" "}
                {new Date(event.expectedDueDate).toLocaleDateString("pt-BR")}
              </p>
            )}

            <a
              href="#presentes"
              className="inline-flex items-center gap-2 bg-gradient-to-r from-[#7B68EE] to-[#9F7AEA] text-white px-5 md:px-8 py-3 md:py-4 rounded-full font-semibold text-sm md:text-lg shadow-lg hover:shadow-xl transition-all no-underline"
            >
              <i className="fas fa-gift"></i> Ver Lista de Presentes
            </a>
          </div>
        </section>

        {/* Como Funciona - Mobile Friendly */}
        <section className="py-8 md:py-16 bg-white" id="como-funciona">
          <div className="container mx-auto px-4">
            <div className="text-center mb-6 md:mb-12">
              <span className="inline-block bg-[#E8F4F8] text-[#7B68EE] px-3 py-1 rounded-full text-xs font-medium mb-2">
                simples e rápido
              </span>
              <h2 className="text-xl md:text-3xl font-bold text-[#2D3748] mb-2">
                Como Funciona
              </h2>
              <p className="text-[#4A5568] text-sm">
                Presentear nunca foi tão fácil!
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 md:gap-8 max-w-4xl mx-auto">
              <div className="text-center bg-gray-50 rounded-xl p-4">
                <div className="bg-gradient-to-br from-[#E8F4F8] to-[#F0E6F6] w-14 h-14 md:w-20 md:h-20 rounded-xl flex items-center justify-center mx-auto mb-3">
                  <i className="fas fa-search text-xl md:text-3xl text-[#7B68EE]"></i>
                </div>
                <h3 className="font-semibold text-[#2D3748] mb-1 text-sm md:text-base">
                  1. Escolha o presente
                </h3>
                <p className="text-[#4A5568] text-xs md:text-sm">
                  Navegue pela lista e encontre o presente perfeito.
                </p>
              </div>
              <div className="text-center bg-gray-50 rounded-xl p-4">
                <div className="bg-gradient-to-br from-[#E8F4F8] to-[#F0E6F6] w-14 h-14 md:w-20 md:h-20 rounded-xl flex items-center justify-center mx-auto mb-3">
                  <i className="fas fa-hand-pointer text-xl md:text-3xl text-[#7B68EE]"></i>
                </div>
                <h3 className="font-semibold text-[#2D3748] mb-1 text-sm md:text-base">
                  2. Clique em Presentear
                </h3>
                <p className="text-[#4A5568] text-xs md:text-sm">
                  Clique no botão para iniciar a compra.
                </p>
              </div>
              <div className="text-center bg-gray-50 rounded-xl p-4">
                <div className="bg-gradient-to-br from-[#E8F4F8] to-[#F0E6F6] w-14 h-14 md:w-20 md:h-20 rounded-xl flex items-center justify-center mx-auto mb-3">
                  <i className="fab fa-whatsapp text-xl md:text-3xl text-[#25D366]"></i>
                </div>
                <h3 className="font-semibold text-[#2D3748] mb-1 text-sm md:text-base">
                  3. Finalize no WhatsApp
                </h3>
                <p className="text-[#4A5568] text-xs md:text-sm">
                  Um atendente vai te ajudar a finalizar.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Lista de Presentes - Mobile Friendly */}
        <section
          className="py-8 md:py-16 bg-gradient-to-b from-[#F8F9FA] to-[#E8F4F8]"
          id="presentes"
        >
          <div className="container mx-auto px-3 md:px-4">
            <div className="text-center mb-6 md:mb-12">
              <span className="inline-block bg-[#F0E6F6] text-[#7B68EE] px-3 py-1 rounded-full text-xs font-medium mb-2">
                Para o baby
              </span>
              <h2 className="text-xl md:text-3xl font-bold text-[#2D3748] mb-2">
                Lista de Presentes
              </h2>
              <p className="text-[#4A5568] text-sm">
                Escolha entre nossa seleção de produtos:
              </p>
            </div>
            {displayProducts.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
                <Gift className="mx-auto mb-3 h-8 w-8 opacity-40" />
                Nenhum presente foi adicionado ainda. Fale com a família ou a
                farmácia.
              </div>
            ) : null}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 md:gap-6">
              {displayProducts.map((pkg: BabyShowerPackage) => (
                <div
                  key={pkg.id}
                  className="product-card bg-white rounded-xl md:rounded-2xl overflow-hidden shadow-md md:shadow-lg"
                >
                  <div
                    className={`bg-gradient-to-br from-[#E8F4F8] to-[#F0E6F6] p-2 md:p-4 flex items-center justify-center aspect-square ${pkg.imageUrl ? "cursor-pointer" : ""}`}
                    onClick={() =>
                      pkg.imageUrl &&
                      setSelectedImage({
                        url: pkg.imageUrl,
                        name: pkg.packageName,
                      })
                    }
                  >
                    {pkg.imageUrl ? (
                      <img
                        src={pkg.imageUrl}
                        alt={pkg.packageName}
                        className="w-full h-full object-contain hover:scale-105 transition-transform p-2"
                      />
                    ) : (
                      <i
                        className={`fas ${pkg.icon || "fa-gift"} text-3xl md:text-6xl text-[#7B68EE]`}
                      ></i>
                    )}
                  </div>
                  <div className="p-2 md:p-4 text-center">
                    <h3 className="font-semibold text-[#2D3748] text-xs md:text-sm mb-0.5 md:mb-1 line-clamp-2">
                      {pkg.packageName}
                    </h3>
                    <p className="text-xs text-[#718096] mb-1 md:mb-2 line-clamp-1">
                      {pkg.description || pkg.sizeLabel}
                    </p>
                    {pkg.price && (
                      <p className="text-sm md:text-lg font-bold text-[#7B68EE] mb-1 md:mb-2">
                        {formatMoney(pkg.price)}
                      </p>
                    )}
                    <button
                      onClick={() => handleWhatsAppRedirect(pkg)}
                      className="btn-presentear w-full inline-flex items-center justify-center gap-1 md:gap-2 text-white px-2 md:px-4 py-2 md:py-3 rounded-lg md:rounded-xl font-medium text-xs md:text-sm"
                    >
                      <i className="fab fa-whatsapp text-sm md:text-lg"></i>
                      <span className="hidden sm:inline">Presentear</span>
                      <span className="sm:hidden">Presentear</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* CTA Section */}
        <section className="py-10 md:py-16 bg-gradient-to-r from-[#7B68EE] to-[#9F7AEA]">
          <div className="container mx-auto px-4 text-center text-white">
            <i className="fas fa-heart text-2xl md:text-4xl mb-3 opacity-80"></i>
            <h2 className="text-xl md:text-3xl font-bold mb-2">
              Obrigado por presentear com amor!
            </h2>
            <p className="opacity-90 mb-4 md:mb-6 max-w-xl mx-auto text-sm md:text-base">
              Cada presente torna a chegada do baby ainda mais especial.
            </p>
            <a
              href={`https://wa.me/${pharmacyWhatsAppNumber}?text=${encodeURIComponent("Olá! Gostaria de saber mais sobre a lista de chá de bebê da Farma Francis.")}`}
              target="_blank"
              className="inline-flex items-center gap-2 bg-white text-[#7B68EE] px-6 md:px-8 py-3 md:py-4 rounded-full font-semibold text-sm md:text-base shadow-lg hover:shadow-xl transition-all no-underline"
            >
              <i className="fab fa-whatsapp text-lg md:text-xl"></i> Falar com a
              Farmácia
            </a>
          </div>
        </section>

        {/* Footer - Mobile Friendly */}
        <footer className="bg-[#2D3748] text-white py-8 md:py-12" id="contato">
          <div className="container mx-auto px-4 text-center">
            <img
              src="/logo-farma-francis.jpg"
              alt="Farma Francis"
              className="h-10 md:h-14 w-auto object-contain bg-white rounded p-1 mx-auto mb-2 md:mb-3"
            />
            <p className="text-[#A0AEC0] mb-4 md:mb-6 text-sm">
              Cuidando da sua família com amor e dedicação
            </p>
            <div className="flex justify-center gap-4 md:gap-6 mb-4 md:mb-6">
              <a
                href={`https://wa.me/${whatsappNumber}`}
                target="_blank"
                className="text-[#A0AEC0] hover:text-white transition-colors"
              >
                <i className="fab fa-whatsapp text-lg md:text-2xl"></i>
              </a>
            </div>
            <p className="text-xs text-[#718096]">
              © {new Date().getFullYear()} Farma Francis. Todos os direitos
              reservados.
            </p>
          </div>
        </footer>
      </div>

      {/* Image Modal */}
      {selectedImage && (
        <div
          className="fixed inset-0 z-[100] bg-black/80 flex items-center justify-center p-4"
          onClick={() => setSelectedImage(null)}
        >
          <div
            className="relative max-w-2xl w-full bg-white rounded-2xl overflow-hidden shadow-2xl"
            onClick={e => e.stopPropagation()}
          >
            <button
              onClick={() => setSelectedImage(null)}
              className="absolute top-2 right-2 z-10 bg-black/50 hover:bg-black/70 text-white rounded-full p-2 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
            <div className="bg-gradient-to-br from-[#E8F4F8] to-[#F0E6F6] p-6 md:p-10 flex items-center justify-center">
              <img
                src={selectedImage.url}
                alt={selectedImage.name}
                className="max-w-full max-h-[60vh] object-contain"
              />
            </div>
            <div className="p-4 text-center bg-white">
              <h3 className="font-semibold text-[#2D3748] text-base md:text-lg">
                {selectedImage.name}
              </h3>
              <p className="text-sm text-[#718096] mt-1">
                Clique fora para fechar
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Message to Parents Modal */}
      {showMessageModal && selectedPackage && (
        <div className="fixed inset-0 z-[200] bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6">
            <h3 className="text-lg font-bold text-[#2D3748] mb-2 flex items-center gap-2">
              <Heart className="w-5 h-5 text-pink-500" />
              Mensagem para os pais
            </h3>
            <p className="text-sm text-[#718096] mb-4">
              Deixe uma mensagem carinhosa para a mamãe e o papai. Ela será
              enviada após a confirmação do pagamento.
            </p>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-[#4A5568] mb-1">
                  Seu nome
                </label>
                <input
                  type="text"
                  value={guestName}
                  onChange={e => setGuestName(e.target.value)}
                  placeholder="Ex: Maria Silva"
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-[#7B68EE] focus:border-transparent"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-[#4A5568] mb-1">
                  Mensagem (opcional)
                </label>
                <textarea
                  value={guestMessage}
                  onChange={e => setGuestMessage(e.target.value)}
                  placeholder="Ex: Que o bebê seja muito abençoado! Estamos felizes em participar desse momento especial."
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-[#7B68EE] focus:border-transparent min-h-[100px]"
                />
              </div>
            </div>

            <div className="flex gap-3 mt-6">
              <Button
                variant="outline"
                onClick={() => setShowMessageModal(false)}
                className="flex-1"
              >
                Cancelar
              </Button>
              <Button
                onClick={handleSubmitMessage}
                disabled={createPurchaseMutation.isPending}
                className="flex-1 bg-gradient-to-r from-[#7B68EE] to-[#9F7AEA] hover:from-[#6B5BC7] hover:to-[#8F6AE6] text-white"
              >
                {createPurchaseMutation.isPending
                  ? "Enviando..."
                  : "Enviar Presente"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Link Modal */}
      {confirmationLink && (
        <div className="fixed inset-0 z-[200] bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6">
            <h3 className="text-lg font-bold text-[#2D3748] mb-2 flex items-center gap-2">
              <Check className="w-5 h-5 text-green-500" />
              Presente Registrado!
            </h3>
            <p className="text-sm text-[#718096] mb-4">
              Seu pedido foi enviado para a farmácia. Após o pagamento, o
              atendente confirmará aqui.
            </p>
            <p className="text-sm text-[#4A5568] mb-3">
              Ou use este link de confirmação (compartilhe com o atendente):
            </p>
            <div className="flex gap-2 mb-4">
              <input
                readOnly
                value={confirmationLink}
                className="flex-1 px-3 py-2 border border-gray-300 rounded bg-gray-50 text-sm"
              />
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  navigator.clipboard.writeText(confirmationLink!);
                  toast.success("Link copiado!");
                }}
              >
                Copiar
              </Button>
            </div>
            <Button
              onClick={() => setConfirmationLink(null)}
              className="w-full"
            >
              Fechar
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
