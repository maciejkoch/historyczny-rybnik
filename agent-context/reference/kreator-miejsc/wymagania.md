# Kreator miejsc z pomocą AI — wymagania

> Status: plan funkcji MVP, aktualizacja 28 listopada 2026. Dokument opisuje uzgodnione wymagania i propozycje do dopracowania, a nie funkcję dostępną w aplikacji. Aktualny stan opisują [README](../../../README.md) i [TECHNICAL](../../../TECHNICAL.md). Obowiązujący model danych określają kontrakty w kodzie; ich opis zawiera [schemat miejsca](../place-schema.md).

## Cel i dostęp

Kreator pozwala administratorowi dodawać i edytować miejsca w aplikacji, łącząc ręczny formularz z pomocą AI w opracowaniu danych i materiałów źródłowych. Zmiany trafiają do wspólnego szkicu. Do chwili jawnej publikacji odbiorcy widzą dotychczasową wersję miejsca.

Kreator jest dostępny wyłącznie administratorom. Odnośnik „Kreator” w menu otwiera osobną stronę. MVP obejmuje interfejs desktopowy; widok mobilny pozostaje poza zakresem. Odbiór implementacji ma być lokalny.

## Lista miejsc

Lista umożliwia wyszukiwanie po nazwie, edycję miejsca i utworzenie nowego. Pokazuje, czy miejsce jest opublikowane, ma nieopublikowane zmiany, czy jest nowym szkicem. Nowy, nieopublikowany szkic można usunąć. Usuwanie i wycofywanie opublikowanych miejsc nie wchodzi do MVP.

„Edytuj” otwiera aktualny szkic; gdy nie ma zmian roboczych, punktem wyjścia są dane opublikowane. „Dodaj nowe miejsce” otwiera pusty formularz nowego szkicu.

## Instrukcje dla AI

Agent otrzymuje stałą instrukcję określającą cel i kontekst pracy: przygotowywanie oraz edycję historycznych miejsc Rybnika, przede wszystkim z okresu przedwojennego. Instrukcja obejmuje znaczenie modelu miejsca, pracę ze źródłami i narzędziami, oznaczanie niepewności, pytanie o niejasne polecenia oraz zgłaszanie zmian. Stałe zasady są utrzymywane wraz z aplikacją.

Na stronie listy miejsc administrator ma dostęp do sekcji **„Instrukcje dla AI”**. Może tam edytować i zapisać dodatkowe wskazówki redakcyjne, np. dotyczące stylu opisów lub sposobu pracy ze źródłami, oraz przywrócić domyślne wskazówki. Interfejs informuje, że wskazówki są wspólne dla administratorów, i pokazuje czas ostatniej zmiany. Zapisana konfiguracja jest przekazywana agentowi przy kolejnych uruchomieniach bez potrzeby wydania nowej wersji aplikacji.

Dodatkowe wskazówki uzupełniają stałe zasady; nie mogą zastępować zasad uzyskiwania zgody ani obchodzić autoryzacji i walidacji. Uprawnienia i walidacja są egzekwowane przez backend niezależnie od instrukcji dla modelu. To konfiguracja promptu, nie trenowanie ani fine-tuning modelu. Wskazówki są zapisywane niezależnie od historii rozmowy, która w MVP nie jest trwale przechowywana.

## Edytor

Edytor ma trzy sąsiadujące panele, których szerokość można zmieniać:

1. **AI:** rozmowa, dokumenty, postęp pracy i propozycje zmian.
2. **Edycja ręczna:** formularz miejsca, wzmianek, materiałów i lokalizacji.
3. **Podgląd:** karta oparta na ostatnim zapisanym stanie szkicu, aktualizowana po zapisach agenta.

### Asystent znający model miejsca

AI jest asystentem tworzenia i edycji aktualnie otwartego miejsca. Zna aktualny schemat i semantykę pól, wzmianek, materiałów, powiązań oraz lokalizacji; otrzymuje aktualny stan formularza i wie, jakie dokumenty są dostępne. Wynik musi odpowiadać obowiązującemu modelowi i przejść walidację aplikacji.

AI rozumie kontekst bieżącej rozmowy i wykorzystuje go do interpretowania poleceń, takich jak „dodaj wzmiankę”, „zrób wycinek ze skanu na stronie 5” czy „uzupełnij źródło tej wzmianki”. Powinno ograniczać zmiany do wskazanego zakresu. Gdy nie da się jednoznacznie ustalić intencji albo obiektu zmiany, prosi o doprecyzowanie. Nie wymyśla nieznanych danych.

Administrator przekazuje polecenia w rozmowie i dodaje prywatne PDF-y lub obrazy przyciskiem „Dodaj źródła”. AI korzysta z rozmowy, bieżącego formularza i plików potrzebnych do zadania. Wskazuje wykorzystane źródła, znane numery stron i problemy z odczytem. Administrator może też podać publiczny link HTTPS w rozmowie. Agent wskazuje użyty adres i zgłasza problemy z dostępem. Administrator może też włączyć wyszukiwanie publicznego tematu w Google dla rozmowy. Opcja jest domyślnie wyłączona.

Historia rozmowy jest zachowana w bieżącej sesji edycji, lecz nie jest trwale zapisywana. Po ponownym otwarciu miejsca czat jest pusty, a formularz zawiera zapisany szkic.

### Dokumenty i skany

Prywatne źródła pozostają przypisane do miejsca przy kolejnym otwarciu edytora, publikacji i przywróceniu wersji. Lista pod rozmową pokazuje pliki i stan przesyłania oraz umożliwia ponowienie operacji i usuwanie. Usunięcie nowego szkicu usuwa jego źródła.

AI może przeanalizować wielostronicowy PDF i wybrać właściwą stronę. Proponuje dodanie całej strony albo zaznaczenie fragmentu ramką i pyta administratora o zgodę na dodanie materiału. Jeżeli wynika to z polecenia lub kontekstu, wiąże materiał z właściwą wzmianką. Administrator ocenia gotowy materiał w karcie szkicu po zapisie. W formularzu nie rysuje ręcznie ramki.

### Praca AI i zatwierdzanie zmian

Interfejs pokazuje, że AI pracuje, i przedstawia możliwie szczegółowy, rzeczywisty postęp — zakres dostępnych informacji zależy od wybranego rozwiązania. Nie należy sugerować działań, których nie można potwierdzić. Podczas pracy AI formularz jest tylko do odczytu.

- **Nowe miejsce z pustym szkicem:** agent może od razu uzupełniać cały szkic. Pusty szkic to szkic nowego miejsca bez treści wprowadzonej przez administratora lub agenta. Wartości techniczne i domyślne nie stanowią treści. Zgoda nie jest potrzebna w trakcie tego samego zadania rozpoczętego na pustym szkicu.
- **Istniejące miejsce lub uzupełniony szkic:** przed pierwszym zapisem danego zadania agent krótko przedstawia w panelu AI zamierzony zakres, np. „Proponuję zmienić opis i dodać wzmiankę”. Administrator może zgodzić się, odmówić lub doprecyzować zakres własnymi słowami. Po „dodaj wzmiankę, ale nie zmieniaj opisu” agent zapisuje samą wzmiankę.

Backend przekazuje stan szkicu. Model stosuje instrukcję rozmowy i wywołuje narzędzie zapisu, gdy zakres edycji jest uzgodniony. Dodanie skanu PDF jako materiału wymaga zgody także w pustym nowym szkicu. Formularz i karta pokazują kolejne zapisy do tego samego szkicu, który edytuje administrator. Jeśli agent powołuje się na źródło, podaje jego nazwę oraz dostępne wskazanie, np. stronę dokumentu. Publikacja jest osobną akcją administratora.

Przed uruchomieniem agenta aplikacja kończy automatyczny zapis ręcznych zmian. W przypadku błędu informuje o nim i wstrzymuje uruchomienie. Ostatni zapis wspólnego szkicu wygrywa również przy pracy dwóch administratorów. Po przerwaniu połączenia aplikacja ponownie odczytuje szkic, żeby pokazać faktycznie zapisany stan.

Po każdej odpowiedzi AI panel pokazuje szacowany koszt tej odpowiedzi oraz sumę dla otwartej rozmowy. Koszt odpowiedzi uwzględnia wszystkie wywołania modelu wykonane w jej ramach.

## Formularz ręczny

Formularz odzwierciedla aktualny model miejsca i umożliwia edycję jego danych. Zmiany zapisują się automatycznie do szkicu.

### Miejsce

- nazwa, slug i krótki opis;
- tagi wraz z kolejnością — pierwszy określa ikonę miejsca;
- udokumentowany okres: początek i koniec;
- informacja, czy miejsce istnieje współcześnie: tak, nie lub nie wiadomo;
- adres historyczny;
- lokalizacja, wzmianki oraz materiały opisane poniżej.

Daty zachowują znaną dokładność: rok, miesiąc lub pełną datę. Nieznane dane pozostają nieustalone.

### Wzmianki

Administrator może dodawać, edytować i usuwać wzmianki. Każda obejmuje tytuł, opis lub streszczenie, datę publikacji źródła, datę lub okres opisywanego zdarzenia, nazwę i link do źródła, wskazanie fragmentu (np. stronę PDF) oraz powiązania z materiałami miejsca.

### Materiały

Administrator może dodawać i usuwać zdjęcia oraz skany, edytować dane materiałów i wskazać jeden materiał główny. Galeria obejmuje także skany z ramką przygotowane przez AI. Materiał może być powiązany ze wzmiankami.

Dane materiału obejmują plik, tekst alternatywny, datę, nazwę i link do źródła oraz oznaczenie materiału głównego. Identyfikatory, ścieżki, wymiary i sumy kontrolne wynikające z kontraktu obsługuje aplikacja. Osoba dodająca materiał odpowiada za prawo do jego udostępnienia; stan praw lub brak potwierdzenia nie blokuje dodawania ani wyświetlania.

### Lokalizacja

Pod formularzem znajduje się mapa umożliwiająca wskazanie punktu, określenie dokładności jako dokładna albo przybliżona i dodanie opcjonalnego wyjaśnienia. Lokalizacja może pozostać nieustalona. Zmiana w kreatorze trafia do szkicu i staje się publiczna przy jego publikacji.

## Zapis, podgląd i publikacja

Szkic jest wspólny dla administratorów. Ręczne zmiany zapisują się automatycznie, a interfejs pokazuje stan zapisu. Nieudany zapis musi być widoczny i możliwy do ponowienia. Podgląd szkicu przedstawia ostatni zapis, także po edycji przez AI, i jest odróżniony od wersji publicznej.

Przycisk „Publikuj” publikuje zapisany szkic: tworzy publiczną kartę nowego miejsca albo zastępuje opublikowaną wersję istniejącego. Przed publikacją aplikacja sprawdza dane wymagane przez kontrakt. Miejsce można opublikować bez lokalizacji, zdjęcia i innych niewymaganych danych.

„Przywróć opublikowaną wersję” odrzuca nieopublikowane zmiany istniejącego miejsca i przywraca jego publiczne dane, w tym lokalizację i materiały. Prywatne źródła zachowują przypisanie do miejsca. Historia rozmowy pozostaje w pamięci otwartego edytora.

## Scenariusze

### Nowe miejsce

1. Administrator wybiera „Dodaj nowe miejsce”.
2. Wprowadza dane ręcznie lub przekazuje AI polecenia oraz dodaje PDF-y lub obrazy.
3. Jeśli szkic jest pusty, agent uzupełnia go od razu, a formularz i karta pokazują kolejne zapisy.
4. Gdy administrator zleci nowe zmiany w uzupełnionym szkicu, agent najpierw uzyskuje zgodę na ich zakres.
5. Administrator sprawdza zapisany szkic i publikuje go osobną akcją.

### Edycja istniejącego miejsca

1. Administrator wyszukuje miejsce i otwiera jego szkic; czat zaczyna się od pustej rozmowy.
2. Poprawia dane ręcznie albo prosi AI o przygotowanie zmiany.
3. Agent przedstawia krótki zakres zmian w panelu AI. Administrator zatwierdza, odrzuca lub wskazuje, co agent ma wykonać.
4. Formularz i podgląd pokazują zapisane zmiany agenta. Administrator sprawdza szkic i publikuje go albo przywraca wersję opublikowaną.

## Kryteria odbioru

- Dostęp do kreatora i jego operacji jest ograniczony do administratorów także po stronie serwera.
- Administrator może znaleźć miejsce, otworzyć jego szkic, utworzyć nowe miejsce i usunąć nieopublikowany nowy szkic.
- Formularz obsługuje dane aktualnego modelu miejsca, wzmianki, materiały i lokalizację.
- Szkic zapisuje się automatycznie i jest dostępny po ponownym otwarciu; błędy zapisu nie są prezentowane jako sukces.
- Prywatne źródła pozostają dostępne. Po ponownym otwarciu miejsca rozmowa jest pusta.
- Agent otrzymuje stałe instrukcje o celu i kontekście projektu. Administrator może z listy miejsc zapisać lub przywrócić wspólne dodatkowe wskazówki, które działają bez wydania aplikacji i nie omijają zabezpieczeń.
- AI rozumie cel pracy, model, aktualny formularz i kontekst bieżącej rozmowy; korzysta z wybranych PDF-ów i obrazów przypisanych do miejsca i wskazuje istotne strony.
- AI może przygotować skan z ramką bez ręcznego rysowania jej w formularzu.
- Agent zaczyna od razu na nowym pustym szkicu. Przy uzupełnionym szkicu opowiada krótko o zamierzonych zmianach i czeka na zgodę. Użytkownik może zaakceptować część propozycji lub poprosić o jej zmianę w rozmowie.
- Formularz jest tylko do odczytu podczas aktywnej pracy AI. Formularz i podgląd pokazują zapisane zmiany.
- Przed pracą AI ręczne zmiany są zapisane, a błąd zapisu jest zgłaszany. Ostatni zapis wspólnego szkicu wygrywa.
- Po każdej odpowiedzi AI panel pokazuje szacowany koszt odpowiedzi i łączny szacunek rozmowy.
- Publikacja jest osobną akcją administratora, a wersję opublikowaną można przywrócić.
- Błędy odczytu, pracy AI, zapisu i publikacji są czytelne i nie są przedstawiane jako powodzenie.

## Kierunek technologiczny agenta

Wstępnie przyjmujemy Genkit jako framework agenta oraz **Gemini 3.5 Flash-Lite** jako model startowy w Google Cloud. Wykonano ograniczone próby modelu z konta operatora; dostęp z docelowego konta funkcji, integracja z Genkit i jakość na rzeczywistych skanach wymagają potwierdzenia. Wyniki i zakres sprawdzenia opisuje [wstępna architektura](architektura-wstepna.md). Porównanie innych modeli zaplanowano na później. Wybór nie oznacza skonfigurowania ani wdrożenia usługi.

## Otwarte decyzje techniczne

W kolejnym etapie należy określić: sposób przechowywania, kontroli dostępu i wersjonowania edytowalnych wskazówek oraz ich łączenia ze stałymi instrukcjami; sposób uruchomienia Genkit i przekazywania kolejnych zmian do interfejsu, obsługę przerwanej sesji i rzeczywisty zakres informacji o postępie; utrzymanie kontekstu i jego ograniczenia; bezpieczny odczyt linków i PDF-ów; mechanizm skanów z ramką; cykl życia plików; szczegóły struktury wspólnych szkiców, publikacji i przywracania oraz wymagane zmiany Firebase, zabezpieczeń i dokumentacji. Ustalenia te nie są jeszcze deklaracją wdrożenia ani wyboru dostawcy.
