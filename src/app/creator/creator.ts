import { Injectable } from '@angular/core';
import { z } from 'zod';
import {
  creatorListResponseSchema,
  draftResponseSchema,
  draftMaterialSchema,
} from '../../../functions/src/contracts/creator.mjs';
import {
  aiChatEventSchema,
  aiChatHistorySchema,
  aiChatResultSchema,
  aiChatRequestSchema,
} from '../../../functions/src/contracts/creator-ai.mjs';
import {
  SOURCE_MAX_IMAGE_BYTES,
  SOURCE_MAX_PDF_BYTES,
  sourceManagementListSchema,
  sourceMetadataSchema,
} from '../../../functions/src/contracts/creator-source.mjs';
import {
  libraryPreviewSchema,
  librarySourceSchema,
  sourceLibrarySchema,
} from '../../../functions/src/contracts/source-library.mjs';
import { FIREBASE_DEV } from '../places/runtime-config';

export type CreatorItem = z.infer<typeof creatorListResponseSchema>['places'][number];
export type CreatorDraft = z.infer<typeof draftResponseSchema>;
export type CreatorSource = z.infer<typeof sourceManagementListSchema>[number];
export type SourceLibrary = z.infer<typeof sourceLibrarySchema>;
type AiRequest = z.infer<typeof aiChatRequestSchema>;
class CreatorSourceRequestError extends Error {}

type AiEvent = z.infer<typeof aiChatEventSchema>;
@Injectable({ providedIn: 'root' })
export class Creator {
  private readonly local =
    typeof window !== 'undefined' &&
    window.location.hostname === 'localhost' &&
    ['4200', '4300'].includes(window.location.port);
  private async call(name: string, data: object, sourceRequest = false): Promise<unknown> {
    if (this.local) {
      const [{ getApp }, { getAuth }] = await Promise.all([
        import('firebase/app'),
        import('firebase/auth'),
      ]);
      const user = getAuth(getApp()).currentUser;
      if (!user) throw new Error('Authentication required');
      const token = await user.getIdToken();
      const response = await fetch(
        `http://127.0.0.1:5002/historyczny-rybnik/europe-central2/${name}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ data }),
        },
      );
      if (!response.ok) {
        const body = sourceRequest ? await response.json().catch(() => null) : null;
        const error = body?.error;
        if (
          error &&
          ['INVALID_ARGUMENT', 'FAILED_PRECONDITION', 'RESOURCE_EXHAUSTED'].includes(error.status)
        )
          throw new CreatorSourceRequestError(error.message);
        throw new Error('Creator request failed');
      }
      return (await response.json()).result;
    }
    const { functions, httpsCallable } = await this.functions();
    return (await httpsCallable(functions, name)(data)).data;
  }

  private functionsPromise?: ReturnType<Creator['initializeFunctions']>;

  private functions() {
    return (this.functionsPromise ??= this.initializeFunctions().catch((error: unknown) => {
      this.functionsPromise = undefined;
      throw error;
    }));
  }

  private async initializeFunctions() {
    const [{ getApps, initializeApp }, sdk] = await Promise.all([
      import('firebase/app'),
      import('firebase/functions'),
    ]);
    const app = getApps()[0] ?? initializeApp(FIREBASE_DEV.firebase);
    if (!this.local) {
      const { initializeAppCheck, ReCaptchaEnterpriseProvider } =
        await import('firebase/app-check');
      initializeAppCheck(app, {
        provider: new ReCaptchaEnterpriseProvider(FIREBASE_DEV.appCheckSiteKey),
        isTokenAutoRefreshEnabled: true,
      });
    }
    return {
      httpsCallable: sdk.httpsCallable,
      httpsCallableFromURL: sdk.httpsCallableFromURL,
      functions: sdk.getFunctions(app, 'europe-central2'),
    };
  }

  async chatHistory(id: string) {
    return aiChatHistorySchema.parse(await this.call('placesDevCreatorAiHistory', { id }));
  }

  async clearChat(id: string) {
    return aiChatHistorySchema.parse(await this.call('placesDevCreatorAiClear', { id }));
  }

  async chat(input: AiRequest, onEvent: (event: AiEvent) => void, signal: AbortSignal) {
    const { functions, httpsCallable, httpsCallableFromURL } = await this.functions();
    const name = 'placesDevCreatorAi';
    const request = this.local
      ? httpsCallableFromURL<AiRequest>(
          functions,
          `http://127.0.0.1:5002/historyczny-rybnik/europe-central2/${name}`,
        )
      : httpsCallable<AiRequest>(functions, name);
    const result = await request.stream(aiChatRequestSchema.parse(input), {
      signal: AbortSignal.any([signal, AbortSignal.timeout(110_000)]),
    });
    const [data] = await Promise.all([
      result.data,
      (async () => {
        for await (const event of result.stream) onEvent(aiChatEventSchema.parse(event));
      })(),
    ]);
    return aiChatResultSchema.parse(data);
  }

  async list(): Promise<CreatorItem[]> {
    return creatorListResponseSchema.parse(await this.call('placesDevCreatorList', {})).places;
  }
  async create(): Promise<CreatorDraft> {
    return draftResponseSchema.parse(await this.call('placesDevCreatorCreate', {}));
  }
  async open(id: string): Promise<CreatorDraft> {
    return draftResponseSchema.parse(await this.call('placesDevCreatorOpen', { id }));
  }
  async save(id: string, data: CreatorDraft['data']): Promise<void> {
    z.strictObject({ ok: z.literal(true) }).parse(
      await this.call('placesDevCreatorSave', { id, data }),
    );
  }
  async remove(id: string): Promise<void> {
    z.strictObject({ ok: z.literal(true) }).parse(
      await this.call('placesDevCreatorDelete', { id }),
    );
  }
  async validatePublication(id: string, data: CreatorDraft['data']) {
    return z
      .strictObject({
        ok: z.boolean(),
        issues: z.array(z.strictObject({ path: z.array(z.string()), code: z.string() })),
      })
      .parse(await this.call('placesDevCreatorValidate', { id, data }));
  }
  async publish(id: string, data: CreatorDraft['data']) {
    return z
      .strictObject({
        ok: z.boolean(),
        issues: z.array(z.strictObject({ path: z.array(z.string()), code: z.string() })),
      })
      .parse(await this.call('placesDevCreatorPublish', { id, data }));
  }
  async restore(id: string): Promise<void> {
    z.strictObject({ ok: z.literal(true) }).parse(
      await this.call('placesDevCreatorRestore', { id }),
    );
  }
  async unpublish(id: string): Promise<void> {
    z.strictObject({ ok: z.literal(true) }).parse(
      await this.call('placesDevCreatorUnpublish', { id }),
    );
  }
  async upload(id: string, file: File): Promise<z.infer<typeof draftMaterialSchema>> {
    if (file.size > 8 * 1024 * 1024) throw new Error('Plik jest za duży');
    return draftMaterialSchema.parse(
      await this.call('placesDevCreatorUpload', { id, content: await this.encodeFile(file) }),
    );
  }

  async listSources(id: string): Promise<CreatorSource[]> {
    return sourceManagementListSchema.parse(await this.call('placesDevCreatorSourceList', { id }));
  }

  async uploadSource(id: string, sourceId: string, file: File): Promise<CreatorSource> {
    const metadata = sourceMetadataSchema.parse(
      await this.uploadSourceFile('placesDevCreatorSourceUpload', { id, sourceId }, file),
    );
    return { ...metadata, status: 'ready' };
  }

  async sourceLibrary(): Promise<SourceLibrary> {
    return sourceLibrarySchema.parse(await this.call('placesDevSourceLibrary', {}));
  }

  async uploadLibrarySource(sourceId: string, file: File) {
    return librarySourceSchema.parse(
      await this.uploadSourceFile('placesDevSourceLibraryUpload', { sourceId }, file),
    );
  }

  async previewLibrarySource(sourceId: string): Promise<Blob> {
    const { content, mimeType } = libraryPreviewSchema.parse(
      await this.call('placesDevSourceLibraryPreview', { sourceId }),
    );
    return new Blob([Uint8Array.from(atob(content), (character) => character.charCodeAt(0))], {
      type: mimeType,
    });
  }

  async removeLibrarySource(sourceId: string): Promise<void> {
    z.strictObject({ ok: z.literal(true) }).parse(
      await this.call('placesDevSourceLibraryRemove', { sourceId }),
    );
  }

  private async uploadSourceFile(name: string, ids: { sourceId: string; id?: string }, file: File) {
    const pdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (!file.size) throw new Error('Plik jest pusty.');
    if (file.size > (pdf ? SOURCE_MAX_PDF_BYTES : SOURCE_MAX_IMAGE_BYTES))
      throw new Error(
        pdf ? 'PDF może mieć maksymalnie 20 MiB.' : 'Obraz może mieć maksymalnie 8 MiB.',
      );
    try {
      return await this.call(
        name,
        { ...ids, name: file.name, content: await this.encodeFile(file) },
        true,
      );
    } catch (error) {
      if (error instanceof Error) {
        const code = 'code' in error ? error.code : undefined;
        if (
          code === 'functions/invalid-argument' ||
          code === 'functions/failed-precondition' ||
          code === 'functions/resource-exhausted' ||
          error instanceof CreatorSourceRequestError
        )
          throw error;
      }
      throw new Error('Przesyłanie nie powiodło się. Spróbuj ponownie.');
    }
  }

  async removeSource(id: string, sourceId: string): Promise<void> {
    z.strictObject({ ok: z.literal(true) }).parse(
      await this.call('placesDevCreatorSourceRemove', { id, sourceId }),
    );
  }

  private async encodeFile(file: File): Promise<string> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 32768)
      binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(binary);
  }
}
