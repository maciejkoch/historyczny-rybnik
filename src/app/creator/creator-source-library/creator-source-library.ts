import {
  ChangeDetectionStrategy,
  Component,
  afterNextRender,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { idSchema } from '../../../../functions/src/contracts/places.mjs';
import { PortalHeader } from '../../layout/portal-header/portal-header';
import { ConfirmDialog } from '../../shared/confirm-dialog/confirm-dialog';
import { Creator, SourceLibrary } from '../creator';

@Component({
  selector: 'app-creator-source-library',
  imports: [ConfirmDialog, PortalHeader, RouterLink],
  templateUrl: './creator-source-library.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CreatorSourceLibrary {
  private readonly creator = inject(Creator);
  private readonly route = inject(ActivatedRoute);
  private readonly removeDialog = viewChild.required<ConfirmDialog>('removeDialog');
  private pendingUpload?: { id: string; file: File };
  readonly returnLink = ['/kreator', ...this.draftSegment()];
  readonly library = signal<SourceLibrary | null>(null);
  readonly loading = signal(true);
  readonly uploading = signal(false);
  readonly opening = signal(false);
  readonly listError = signal(false);
  readonly uploadError = signal('');
  readonly previewError = signal('');
  readonly added = signal('');
  readonly pendingRemoval = signal<SourceLibrary['sources'][number] | null>(null);
  readonly removing = signal(false);
  readonly removeError = signal('');
  readonly removed = signal('');

  constructor() {
    afterNextRender(() => void this.load());
  }

  private draftSegment(): string[] {
    const draftId = idSchema.safeParse(this.route.snapshot.queryParamMap.get('szkic'));
    return draftId.success ? [draftId.data] : [];
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.listError.set(false);
    try {
      this.library.set(await this.creator.sourceLibrary());
    } catch {
      this.listError.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  selectFile(input: HTMLInputElement): void {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.pendingUpload = { id: crypto.randomUUID(), file };
    void this.upload();
  }

  async upload(): Promise<void> {
    if (!this.pendingUpload || this.uploading() || this.removing()) return;
    const { id, file } = this.pendingUpload;
    this.uploading.set(true);
    this.uploadError.set('');
    this.added.set('');
    try {
      const source = await this.creator.uploadLibrarySource(id, file);
      this.pendingUpload = undefined;
      this.added.set(source.title);
      await this.load();
    } catch (error) {
      this.uploadError.set(error instanceof Error ? error.message : 'Nie udało się dodać źródła.');
    } finally {
      this.uploading.set(false);
    }
  }

  async preview(sourceId: string, page?: number): Promise<void> {
    if (this.opening() || this.removing()) return;
    this.previewError.set('');
    const preview = window.open('', '_blank');
    if (!preview) {
      this.previewError.set('Przeglądarka zablokowała kartę podglądu źródła.');
      return;
    }
    preview.opener = null;
    preview.document.title = 'Wczytywanie źródła…';
    preview.document.body.textContent = 'Wczytywanie źródła…';
    this.opening.set(true);
    try {
      const blob = await this.creator.previewLibrarySource(sourceId);
      if (preview.closed) return;
      const url = URL.createObjectURL(blob);
      preview.location.replace(
        page && blob.type === 'application/pdf' ? url + '#page=' + page : url,
      );
      const cleanup = window.setInterval(() => {
        if (!preview.closed) return;
        window.clearInterval(cleanup);
        URL.revokeObjectURL(url);
      }, 2000);
    } catch {
      preview.close();
      this.previewError.set('Nie udało się otworzyć źródła.');
    } finally {
      this.opening.set(false);
    }
  }

  askToRemove(source: SourceLibrary['sources'][number]): void {
    this.pendingRemoval.set(source);
    this.removeDialog().open();
  }

  async confirmRemoval(confirmed: boolean): Promise<void> {
    const source = this.pendingRemoval();
    this.pendingRemoval.set(null);
    if (!confirmed || !source || this.removing()) return;
    this.removing.set(true);
    this.removeError.set('');
    this.removed.set('');
    this.added.set('');
    try {
      await this.creator.removeLibrarySource(source.id);
      this.library.update(
        (data) =>
          data && {
            ...data,
            sources: data.sources.filter(({ id }) => id !== source.id),
          },
      );
      this.removed.set(source.title);
      await this.load();
    } catch {
      this.removeError.set('Nie udało się usunąć źródła. Spróbuj ponownie.');
    } finally {
      this.removing.set(false);
    }
  }
}
