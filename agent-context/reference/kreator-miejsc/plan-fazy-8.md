# Kreator miejsc — plan techniczny fazy 8

Plan implementacji na bazie `codex/creator` po PR #45. Agent wybiera z PDF-u całą stronę jako materiał albo wskazuje fragment do oznaczenia ramką. Po zapisaniu materiał pojawia się w istniejącym podglądzie karty szkicu i może być powiązany z istniejącą lub nową wzmianką.

Pierwsza wersja korzysta z PDF-ów dodanych do prywatnych źródeł bieżącego miejsca. Publiczny PDF znaleziony w rozmowie można pobrać i dodać jako plik źródłowy.

## Odpowiedzialność agenta i kodu

| Etap | Agent / LLM | Kod aplikacji |
| --- | --- | --- |
| Źródło i strona | Wybiera PDF i stronę odpowiednią do polecenia. | Udostępnia źródła bieżącego szkicu i sprawdza numer strony. |
| Ramka | Decyduje, czy zaznaczyć fragment. Jeśli tak, wskazuje współrzędne na obrazie strony. | Przygotowuje obraz do analizy i sprawdza geometrię ramki. |
| Zgoda | Stosuje wspólne zasady edycji szkicu. Gdy potrzebuje zgody, interpretuje odpowiedź administratora w rozmowie. | Sprawdza uprawnienia administratora do operacji na szkicu. |
| Generowanie | Gdy materiał jest objęty zapisem szkicu, wywołuje `generateScanImage` z numerem strony i opcjonalną ramką. | Renderuje stronę, rysuje podaną ramkę, zapisuje obraz i miniaturę w Storage oraz zwraca `materialId`. |
| Dołączenie | Przekazuje `materialId` i opcjonalny `mentionId` do `editDraft`. | Sprawdza powiązanie materiału z bieżącym szkicem i turą. Dodaje materiał do galerii i wiąże go z wybraną wzmianką w jednej transakcji. |
| Wynik | Po potwierdzeniu zgłasza, co dodał, albo opisuje błąd. | Aktualizuje kartę szkicu po zapisie i sprząta pliki niedołączone w zakończonej operacji. |

## Decyzja agenta i zgoda

1. Agent wybiera PDF przez `listSources` i ustala fizyczny numer strony przez `analyzeSource`, korzystając także z wyników wcześniejszego odczytu. Jeżeli administrator wskazał stronę, agent może użyć wskazanego numeru. Numeracja zaczyna się od `1` na początku pliku. Gdy analiza całego PDF-u przekracza istniejący limit i numeru nie udało się ustalić, agent prosi o numer strony lub krótszy PDF.
2. Agent ustala, czy materiałem będzie cała strona. Jeśli istotny jest konkretny fragment, agent używa `analyzeScanPage`, aby uzyskać współrzędne ramki. W propozycji podaje źródło, stronę i fragment oraz informuje, czy powiąże materiał ze wzmianką.
3. Agent stosuje zasady zapisu z fazy 6. Przy pustym nowym szkicu może wykonać zleconą edycję od razu. Przy uzupełnionym szkicu opisuje zakres zmian, w tym materiał, i interpretuje odpowiedź administratora w rozmowie. W propozycji wskazuje, że obraz będzie dostępny pod publicznym adresem od przesłania do Storage. Przy odmowie lub zgodzie na zakres bez materiału agent pomija generowanie.
4. Gdy materiał jest objęty zapisem, agent wywołuje `generateScanImage` z numerem strony i opcjonalną ramką. Gdy narzędzie zwróci `materialId`, agent przekazuje go w tej samej turze do `editDraft`, razem z opcjonalnym identyfikatorem wzmianki.

## Analiza strony i generowanie obrazu

- `analyzeScanPage` przekazuje Gemini obraz całej strony oraz krótki opis lub cytat szukanego fragmentu. Model zwraca prostokąt `{ left, top, right, bottom }` lub zgłasza brak albo niejednoznaczność fragmentu. Współrzędne są całkowite od `0` do `1000`, liczone od lewego górnego rogu obrazu już po obrocie. Obraz wejściowy dla Gemini można proporcjonalnie zmniejszyć z zachowaniem całej strony. Wynik analizy jest dostępny w istniejącej historii rozmowy.
- `generateScanImage({ sourceId, page, box? })` renderuje całą wskazaną stronę. Jeśli przekazano `box`, backend waliduje zakres i kolejność współrzędnych oraz minimalny rozmiar prostokąta w pikselach, po czym Sharp rysuje ramkę. Przy krawędzi obrys rysujemy wewnątrz strony. Narzędzie przygotowuje pełny WebP do 8 MiB i miniaturę, korzystając ze wspólnej logiki ręcznego uploadu.
- Narzędzie samo nadaje `materialId` i zapisuje oba pliki pod docelowymi ścieżkami materiału w Storage z warunkiem generacji. Zwraca `materialId` po udanym zapisie obu plików. Backend rejestruje w bieżącej turze zweryfikowane metadane materiału, w tym wymiary, sumy, ścieżki, generacje obiektów i pochodzenie. Narzędzie kończy pracę po zapisaniu plików i pozostawia powiązanie ze szkicem do `editDraft`.
- Analiza i generowanie używają tego samego renderera PDF.js z uwzględnieniem widocznego obszaru i obrotu strony. Przed pobraniem backend sprawdza typ źródła, numer strony, rozmiar i budżet tury. Odczyt przez `openCreatorSources` weryfikuje plik w kontekście bieżącego szkicu. Worker oparty na `creator-source-pdf.mjs` zachowuje ograniczenia parsowania z fazy 7 i nie pobiera zasobów wskazanych przez PDF. Na początku sprawdzamy renderowanie PDF-u tekstowego i skanu na Node 22 na macOS i Linuksie oraz zgodność ewentualnej zależności Canvas z runtime Functions.
- Początkowy budżet to do dwóch nowych rasteryzacji na turę, maksymalnie 12 sekund dla pojedynczej rasteryzacji i 12 mln pikseli na stronę. Próby zakończone błędem również zużywają limit. Współbieżne rasteryzacje i bufory mają limit na proces. Wartości weryfikujemy na rzeczywistych skanach w granicach limitu czasu i pamięci funkcji AI. Koszt analizy obrazu wchodzi do istniejącego szacunku odpowiedzi i rozmowy.

## Dołączenie materiału do szkicu

- `editDraft` przyjmuje opcjonalne `attachMaterial: { materialId, mentionId? }` obok dotychczasowych pól szkicu. Backend rozpoznaje wygenerowany `materialId` wyłącznie w rejestrze bieżącej tury i szkicu. Czyta metadane z rejestru, dodaje materiał do galerii i dopisuje jego ID do wskazanej wzmianki, również gdy wzmianka powstaje w tym samym wywołaniu. Publiczny `sourceUrl` uzupełnia wyłącznie na podstawie znanego adresu publikacji. Oryginalny PDF pozostaje w prywatnym rejestrze źródeł.
- Backend sprawdza bieżący stan szkicu jak `patchCreatorAiDraft` i zapisuje materiał oraz opcjonalne powiązanie ze wzmianką w jednej transakcji Firestore. Po zatwierdzeniu transakcji istniejące zdarzenie `saved` aktualizuje formularz i kartę szkicu. Agent podaje nazwę źródła, stronę i informację o powiązaniu. Publiczna karta miejsca pokazuje zmiany po osobnej publikacji.
- Ponowne dołączenie tego samego `materialId` w bieżącej turze wykorzystuje istniejący wpis w galerii. Przy błędzie przesłania lub zakończeniu tury z niedołączonym materiałem backend usuwa wyłącznie generacje plików utworzone przez tę operację. Przy nieznanym wyniku transakcji sprzątanie czeka na potwierdzenie, że zapis się nie powiódł. Po przerwaniu połączenia edytor ponownie odczytuje stan szkicu. Pliki osierocone po awarii procesu obejmuje wspólne zadanie porządkowania materiałów.
- Przepływ korzysta z istniejącego chronionego API agenta i wyjątku lokalnego opisanego w SECURITY. Przed wdrożeniem sprawdzamy minimalne uprawnienia konta usługi do odczytu źródeł i obsługi materiałów.

## Kolejność implementacji i odbiór

1. Uruchomić rasteryzację pojedynczej strony z limitem. Sprawdzić geometrię na stronach pionowych, obróconych i przyciętych oraz czytelność ramki w miniaturze wielokolumnowego skanu.
2. Podłączyć analizę strony, generowanie plików w Storage i ich dołączanie przez `editDraft`. Sprawdzić oba warianty generowania, odmowę, zgodę tylko na wzmiankę, błędny numer strony, nieprawidłowy prostokąt, źródło z innego szkicu, identyfikator z innej tury, niedołączony obraz, ponowienie dołączenia, anulowanie, konflikt szkicu i częściowy błąd przesłania. Sprawdzić uprawnienia API i prywatność oryginału.
3. Odbiór odbywa się lokalnie z rzeczywistym Gemini i bazą `places-dev`. Na wielostronicowej gazecie administrator sprawdza oba warianty, miniatury i powiązanie ze wzmianką w zapisanym szkicu. Materiały pozostają dostępne po ponownym otwarciu edytora. Uruchomić testy backendu, odpowiednie testy emulatorów i `npm run build`. Po implementacji zaktualizować główny README, TECHNICAL i README zmienionych folderów.
