import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { trpc } from "@/lib/trpc";
import { useState } from "react";
import { toast } from "sonner";

const emptyNewCustomer = {
  name: "",
  email: "",
  phone: "",
  cpfCnpj: "",
  address: "",
  city: "",
  state: "",
  zipCode: "",
  status: "active" as "active" | "inactive" | "blocked",
  notes: "",
};

type NewCustomerDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export default function NewCustomerDialog({
  open,
  onOpenChange,
}: NewCustomerDialogProps) {
  const utils = trpc.useUtils();
  const [newCustomer, setNewCustomer] = useState({ ...emptyNewCustomer });

  const createCustomer = trpc.crm.create.useMutation({
    onSuccess: () => {
      utils.crm.list.invalidate();
      utils.crm.stats.invalidate();
      toast.success("Cliente criado com sucesso!");
      onOpenChange(false);
      setNewCustomer({ ...emptyNewCustomer });
    },
    onError: error => {
      toast.error(`Erro ao criar cliente: ${error.message}`);
    },
  });

  const handleCreateCustomer = () => {
    if (!newCustomer.name.trim()) {
      toast.error("O nome é obrigatório");
      return;
    }
    createCustomer.mutate({
      name: newCustomer.name,
      email: newCustomer.email || undefined,
      phone: newCustomer.phone || undefined,
      cpfCnpj: newCustomer.cpfCnpj || undefined,
      address: newCustomer.address || undefined,
      city: newCustomer.city || undefined,
      state: newCustomer.state || undefined,
      zipCode: newCustomer.zipCode || undefined,
      status: newCustomer.status,
      notes: newCustomer.notes || undefined,
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Adicionar cliente</DialogTitle>
          <DialogDescription>
            Preencha os dados do novo cliente. O nome é obrigatório.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6 py-2">
          <section className="space-y-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Dados básicos
            </p>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>Nome completo *</Label>
                <Input
                  placeholder="Ex: Maria Silva"
                  value={newCustomer.name}
                  onChange={e =>
                    setNewCustomer({ ...newCustomer, name: e.target.value })
                  }
                />
              </div>
              <div className="space-y-2">
                <Label>Telefone</Label>
                <Input
                  placeholder="(00) 00000-0000"
                  value={newCustomer.phone}
                  onChange={e =>
                    setNewCustomer({ ...newCustomer, phone: e.target.value })
                  }
                />
              </div>
              <div className="space-y-2">
                <Label>Email</Label>
                <Input
                  type="email"
                  placeholder="maria@exemplo.com"
                  value={newCustomer.email}
                  onChange={e =>
                    setNewCustomer({ ...newCustomer, email: e.target.value })
                  }
                />
              </div>
              <div className="space-y-2">
                <Label>CPF/CNPJ</Label>
                <Input
                  placeholder="000.000.000-00"
                  value={newCustomer.cpfCnpj}
                  onChange={e =>
                    setNewCustomer({ ...newCustomer, cpfCnpj: e.target.value })
                  }
                />
              </div>
            </div>
          </section>

          <Separator />

          <section className="space-y-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Endereço
            </p>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2 sm:col-span-2">
                <Label>Endereço</Label>
                <Input
                  placeholder="Rua, número, complemento"
                  value={newCustomer.address}
                  onChange={e =>
                    setNewCustomer({ ...newCustomer, address: e.target.value })
                  }
                />
              </div>
              <div className="space-y-2">
                <Label>Cidade</Label>
                <Input
                  placeholder="Ex: São Paulo"
                  value={newCustomer.city}
                  onChange={e =>
                    setNewCustomer({ ...newCustomer, city: e.target.value })
                  }
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Estado</Label>
                  <Input
                    placeholder="SP"
                    maxLength={2}
                    value={newCustomer.state}
                    onChange={e =>
                      setNewCustomer({
                        ...newCustomer,
                        state: e.target.value.toUpperCase(),
                      })
                    }
                  />
                </div>
                <div className="space-y-2">
                  <Label>CEP</Label>
                  <Input
                    placeholder="00000-000"
                    value={newCustomer.zipCode}
                    onChange={e =>
                      setNewCustomer({
                        ...newCustomer,
                        zipCode: e.target.value,
                      })
                    }
                  />
                </div>
              </div>
            </div>
          </section>

          <Separator />

          <section className="space-y-2">
            <Label>Observações</Label>
            <Textarea
              placeholder="Notas internas sobre o cliente..."
              value={newCustomer.notes}
              onChange={e =>
                setNewCustomer({ ...newCustomer, notes: e.target.value })
              }
              rows={3}
            />
          </section>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button
            onClick={handleCreateCustomer}
            disabled={createCustomer.isPending}
          >
            {createCustomer.isPending ? "Criando..." : "Criar cliente"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
