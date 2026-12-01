import { useState, useEffect } from 'react';
import { trpc } from '@/lib/trpc';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { Plus, Pencil, Trash2, Search, GripVertical } from 'lucide-react';
import FarmaDashboardLayout from "@/components/FarmaDashboardLayout";

interface QuickReply {
  id: number;
  title: string;
  content: string;
  category: string | null;
  createdBy: number;
  createdAt: Date;
  updatedAt: Date;
  sortOrder?: number;
}

export default function QuickRepliesManagement() {
  const { toast } = useToast();
  const [searchQuery, setSearchQuery] = useState('');
  const [showDialog, setShowDialog] = useState(false);
  const [editingReply, setEditingReply] = useState<QuickReply | null>(null);
  const [formData, setFormData] = useState({
    title: '',
    content: '',
    category: '',
  });

  const { data: replies, refetch } = trpc.quickReplies.list.useQuery({
    search: searchQuery || undefined,
  });

  const createMutation = trpc.quickReplies.create.useMutation();
  const updateMutation = trpc.quickReplies.update.useMutation();
  const deleteMutation = trpc.quickReplies.delete.useMutation();

  // [DRAG&DROP] reordenar respostas rapidas
  const reorderMutation = trpc.quickReplies.reorder.useMutation({
    onSuccess: () => { refetch(); },
    onError: (error) => {
      toast({ title: 'Erro', description: `Não foi possível salvar a ordem: ${error.message}`, variant: 'destructive' });
      refetch();
    },
  });

  const [orderedReplies, setOrderedReplies] = useState<QuickReply[]>([]);
  const [draggedId, setDraggedId] = useState<number | null>(null);
  const [dragOverId, setDragOverId] = useState<number | null>(null);

  useEffect(() => {
    if (replies) setOrderedReplies([...replies]);
  }, [replies]);

  const dndEnabled = !searchQuery.trim();

  const applyReorder = (fromId: number, toId: number) => {
    if (fromId === toId) return;
    const arr = [...orderedReplies];
    const fi = arr.findIndex((r) => r.id === fromId);
    const ti = arr.findIndex((r) => r.id === toId);
    if (fi < 0 || ti < 0) return;
    const [moved] = arr.splice(fi, 1);
    arr.splice(ti, 0, moved);
    setOrderedReplies(arr);
    reorderMutation.mutate({ orderedIds: arr.map((r) => r.id) });
  };

  const handleDragStart = (e: React.DragEvent, id: number) => {
    setDraggedId(id);
    try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(id)); } catch {}
  };
  const handleDragOver = (e: React.DragEvent, id: number) => {
    if (!dndEnabled) return;
    e.preventDefault();
    if (draggedId != null && id !== draggedId) setDragOverId(id);
  };
  const handleDrop = (e: React.DragEvent, targetId: number) => {
    e.preventDefault();
    const from = draggedId;
    setDraggedId(null);
    setDragOverId(null);
    if (from != null && dndEnabled) applyReorder(from, targetId);
  };
  const handleDragEnd = () => { setDraggedId(null); setDragOverId(null); };

  const handleOpenDialog = (reply?: QuickReply) => {
    if (reply) {
      setEditingReply(reply);
      setFormData({
        title: reply.title,
        content: reply.content,
        category: reply.category || '',
      });
    } else {
      setEditingReply(null);
      setFormData({ title: '', content: '', category: '' });
    }
    setShowDialog(true);
  };

  const handleCloseDialog = () => {
    setShowDialog(false);
    setEditingReply(null);
    setFormData({ title: '', content: '', category: '' });
  };

  const handleSave = async () => {
    if (!formData.title.trim() || !formData.content.trim()) {
      toast({
        title: 'Erro',
        description: 'Título e conteúdo são obrigatórios',
        variant: 'destructive',
      });
      return;
    }

    try {
      if (editingReply) {
        await updateMutation.mutateAsync({
          id: editingReply.id,
          title: formData.title,
          content: formData.content,
          category: formData.category || undefined,
        });
        toast({
          title: 'Sucesso',
          description: 'Resposta rápida atualizada com sucesso',
        });
      } else {
        await createMutation.mutateAsync({
          title: formData.title,
          content: formData.content,
          category: formData.category || undefined,
        });
        toast({
          title: 'Sucesso',
          description: 'Resposta rápida criada com sucesso',
        });
      }
      refetch();
      handleCloseDialog();
    } catch (error: unknown) {
      toast({
        title: 'Erro',
        description: error.message || 'Não foi possível salvar a resposta',
        variant: 'destructive',
      });
    }
  };

  const handleDelete = async (id: number) => {
    if (!confirm('Tem certeza que deseja deletar esta resposta rápida?')) {
      return;
    }

    try {
      await deleteMutation.mutateAsync({ id });
      toast({
        title: 'Sucesso',
        description: 'Resposta rápida deletada com sucesso',
      });
      refetch();
    } catch (error: unknown) {
      toast({
        title: 'Erro',
        description: error.message || 'Não foi possível deletar a resposta',
        variant: 'destructive',
      });
    }
  };

  const getCategoryColor = (category: string | null) => {
    if (!category) return 'bg-gray-100 text-gray-800';
    
    const colors: Record<string, string> = {
      'saudacao': 'bg-blue-100 text-blue-800',
      'despedida': 'bg-green-100 text-green-800',
      'informacao': 'bg-purple-100 text-purple-800',
      'pagamento': 'bg-yellow-100 text-yellow-800',
      'endereco': 'bg-orange-100 text-orange-800',
      'produto': 'bg-pink-100 text-pink-800',
    };

    return colors[category.toLowerCase()] || 'bg-gray-100 text-gray-800';
  };

  return (
    <FarmaDashboardLayout>
      <div className="container mx-auto py-8">
      <div className="mb-8">
        <h1 className="text-3xl font-bold text-gray-900 mb-2">
          Gerenciar Respostas Rápidas
        </h1>
        <p className="text-gray-600">
          Crie e gerencie mensagens prontas para agilizar o atendimento
        </p>
      </div>

      {/* Barra de Ações */}
      <Card className="p-4 mb-6">
        <div className="flex items-center gap-4">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-4 h-4" />
            <Input
              placeholder="Buscar respostas..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-10"
            />
          </div>
          <Button onClick={() => handleOpenDialog()} className="gap-2">
            <Plus className="w-4 h-4" />
            Nova Resposta
          </Button>
        </div>
      </Card>

      {/* Tabela de Respostas */}
      <Card>
        <Table>
          <TableHeader>
            <TableRow>
              {dndEnabled ? <TableHead className="w-10" title="Segure e arraste para reordenar">Ordem</TableHead> : null}
              <TableHead>Título</TableHead>
              <TableHead>Conteúdo</TableHead>
              <TableHead>Categoria</TableHead>
              <TableHead className="text-right">Ações</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {orderedReplies && orderedReplies.length > 0 ? (
              orderedReplies.map((reply) => (
                <TableRow
                  key={reply.id}
                  onDragOver={(e) => handleDragOver(e, reply.id)}
                  onDrop={(e) => handleDrop(e, reply.id)}
                  onDragLeave={() => setDragOverId(null)}
                  className={`${dragOverId === reply.id ? 'bg-indigo-50 ring-1 ring-indigo-300' : ''} ${draggedId === reply.id ? 'opacity-50' : ''}`}
                >
                  {dndEnabled ? (
                    <TableCell className="w-10">
                      <button
                        type="button"
                        draggable
                        aria-label="Arrastar para reordenar"
                        title="Segure e arraste para cima ou para baixo"
                        onDragStart={(e) => handleDragStart(e, reply.id)}
                        onDragEnd={handleDragEnd}
                        className="cursor-grab active:cursor-grabbing touch-none p-1 rounded hover:bg-gray-100 text-gray-400 hover:text-gray-600 select-none"
                      >
                        <GripVertical className="w-4 h-4" />
                      </button>
                    </TableCell>
                  ) : null}
                  <TableCell className="font-medium">{reply.title}</TableCell>
                  <TableCell className="max-w-md truncate">
                    {reply.content}
                  </TableCell>
                  <TableCell>
                    {reply.category ? (
                      <Badge className={getCategoryColor(reply.category)}>
                        {reply.category}
                      </Badge>
                    ) : (
                      <span className="text-gray-400">-</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleOpenDialog(reply)}
                      >
                        <Pencil className="w-4 h-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleDelete(reply.id)}
                        className="text-red-600 hover:text-red-700 hover:bg-red-50"
                      >
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={dndEnabled ? 5 : 4} className="text-center py-8 text-gray-500">
                  Nenhuma resposta rápida encontrada
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Card>

      {/* Dialog de Criar/Editar */}
      <Dialog open={showDialog} onOpenChange={handleCloseDialog}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {editingReply ? 'Editar Resposta Rápida' : 'Nova Resposta Rápida'}
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4">
            <div>
              <label className="text-sm font-medium mb-2 block">
                Título <span className="text-red-500">*</span>
              </label>
              <Input
                placeholder="Ex: Saudação Inicial"
                value={formData.title}
                onChange={(e) => setFormData({ ...formData, title: e.target.value })}
              />
            </div>

            <div>
              <label className="text-sm font-medium mb-2 block">
                Conteúdo <span className="text-red-500">*</span>
              </label>
              <Textarea
                placeholder="Digite o conteúdo da mensagem..."
                value={formData.content}
                onChange={(e) => setFormData({ ...formData, content: e.target.value })}
                rows={5}
              />
            </div>

            <div>
              <label className="text-sm font-medium mb-2 block">
                Categoria (opcional)
              </label>
              <Input
                placeholder="Ex: saudacao, despedida, informacao"
                value={formData.category}
                onChange={(e) => setFormData({ ...formData, category: e.target.value })}
              />
              <p className="text-xs text-gray-500 mt-1">
                Sugestões: saudacao, despedida, informacao, pagamento, endereco, produto
              </p>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={handleCloseDialog}>
              Cancelar
            </Button>
            <Button
              onClick={handleSave}
              disabled={createMutation.isPending || updateMutation.isPending}
            >
              {editingReply ? 'Atualizar' : 'Criar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
    </FarmaDashboardLayout>
  );
}
