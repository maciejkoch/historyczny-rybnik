# Historyczny Rybnik

Aplikacja do poznawania historii Rybnika przez mapę i miejsca.
[Wersja rozwojowa](https://historyczny-rybnik-dev.web.app/).

Operator może przygotować nowe miejsce lub uzupełnić istniejące skillem [rybnik-create-place](.agents/skills/rybnik-create-place/SKILL.md), działającym bez starego warsztatu i synchronizacji. Podgląd obejmuje treść, daty, źródła, historyczne obrazy i ich prawa oraz lokalizację, jeśli można ją ustalić. Dodatkowe znalezione źródła wymagają akceptacji. Po zatwierdzeniu danych importer zapisuje miejsce i obrazy do dev; odbiór w aplikacji wykonuje właściciel.

## Dostępne funkcje

- Z listy kreatora i z otwartego szkicu można przejść na stronę „Źródła”. Administrator może dodać prywatny PDF lub obraz do wspólnej Biblioteki, otworzyć oryginał, usunąć dokument po potwierdzeniu i wrócić do kreatora. Strona zawiera tabelę rejestru miejsc do odczytu. Automatyczne zasilanie rejestru jest zaplanowane w kolejnej fazie.
- Lokalny kreator udostępnia listę miejsc z ikonami głównych tagów i wspólne szkice oraz trzy panele z nagłówkami widocznymi podczas przewijania. Każdy panel można zwinąć do ikony i ponownie otworzyć. Panele AI i Podgląd można poszerzać do granicy, przy której wszystkie sekcje mieszczą się w oknie. Na wąskim ekranie panele układają się pionowo. Listę można filtrować po stanie publikacji, a jej wiersz otwiera edytor; nieopublikowany szkic można usunąć z jego menu. Dane miejsca, wzmianki i lokalizację można edytować w formularzu z automatycznym zapisem szkicu. Mapa lokalizacji udostępnia plan z 1932 r. i regulację jego krycia. Materiały można przesyłać i wiązać ze wzmiankami; obrazy są publicznie dostępne od przesłania. W nagłówku Podglądu można przełączać ostatnią zapisaną wersję szkicu i zapamiętaną w edytorze wersję opublikowaną. Pusty szkic pokazuje wskazówkę „Dodaj miejsce”. Sekcja „Wzmianki” pojawia się w podglądzie po dodaniu wzmianki. Administrator może opublikować miejsce, przywrócić jego publiczną wersję lub wycofać je z publikacji; te operacje działają lokalnie na bazie dev. Panel AI dostępny do lokalnego odbioru edytuje szkic przy użyciu Gemini 4 Hydrogen. Zmiany w nowym pustym szkicu zapisują się od razu. Przy uzupełnionym szkicu lub istniejącym miejscu agent opisuje plan i prosi o zgodę w rozmowie. Na plan można odpowiedzieć własnymi słowami. Panel pokazuje potwierdzenie po zapisie szkicu. Pod rozmową administrator może dodać i usunąć prywatne PDF-y do 20 MiB i obrazy do 8 MiB. Gemini analizuje wybrane oryginalne pliki. Agent podaje nazwę źródła, numer strony PDF-u i problemy z odczytem. Szczegóły analizy pokazują czas, szacowany koszt i użycie cache. Źródła pozostają przy miejscu po publikacji i przywróceniu wersji. Panel pokazuje szacowane koszty w złotówkach, wliczając opłaty za zapytania Google do kosztu odpowiedzi i rozmowy.
- Kreator zapamiętuje zakończone tury czatu osobno dla każdego administratora i szkicu. Po ponownym otwarciu szkicu można kontynuować rozmowę z wcześniejszym kontekstem. Przycisk „Wyczyść czat” usuwa tę rozmowę po potwierdzeniu. Szkic i jego źródła pozostają dostępne.
- Agent może dodać stronę prywatnego PDF-u jako materiał szkicu, opcjonalnie z ramką i powiązaniem ze wzmianką. Zasady zgody są wspólne dla wszystkich edycji szkicu. Gotowy materiał pojawia się na karcie szkicu po zapisie. Do lokalnego odbioru używamy `http://localhost:4300/kreator`.
- W rozmowie z agentem można wkleić publiczny link HTTPS. Agent odczytuje źródło, wskazuje wykorzystany adres i podaje numer strony, gdy uda się go ustalić dla PDF-u. Aby przeanalizować plik dostępny z rekordu bibliotecznego, wklej bezpośredni adres pliku. Domyślnie wyłączona opcja „Szukaj w internecie” pozwala agentowi znaleźć publiczne źródła w Google. Agent może doprecyzować wyszukiwanie w tej samej odpowiedzi i zawęzić je do wskazanych serwisów. W odpowiedzi cytuje wykorzystane źródła i podaje bezpośrednie adresy wydawców, gdy są dostępne. Czat wyświetla odpowiedź w trakcie generowania. Podczas odpowiedzi AI lub wczytywania źródła można pisać następną wiadomość. W rozmowie można odwołać się do znalezionej publikacji i poprosić o propozycję wzmianki, a uzgodnić zakres zmian w rozmowie. Przy tematach historycznych agent przyjmuje Rybnik i lata 1918–1939, o ile w wiadomości nie wskażesz innego zakresu.
- Strona „O nas” z opisem portalu, map i pracy na źródłach, dostępna z menu pod `/o-nas`.
- Mapa współczesnego Rybnika z przesuwaniem i przybliżaniem; widok początkowy i przycisk powrotu centrują ją na Rynku.
- Plan miasta z 1932 r., domyślnie włączony z kryciem 100%, z regulacją przezroczystości i oznaczeniem zasięgu. Zapisane preferencje użytkownika mają pierwszeństwo.
- Wyszukiwanie miejsc i karty miejsc z opisem, źródłami oraz osobnym adresem.
- Karta może pokazać zdjęcie główne oraz galerię materiałów miejsca, otwieraną w PhotoSwipe; stan lokalizacji opisuje kolorowa etykieta. Skany mogą pokazywać pełną stronę z ramką wskazującą fragment dotyczący miejsca.
- Przełączanie mapy, wyszukiwania i szczegółów miejsca na telefonie i komputerze; zwinięte panele na komputerze mają ikonę wyszukiwania i ikonę głównego tagu wybranego miejsca.
- Ustawienia prywatności: osobne zgody na zapamiętywanie ustawień oraz usługi Google do logowania i edycji. Aktualne opublikowane miejsca są dostępne także bez zgody.
- Globalne menu we wspólnym górnym nagłówku: panel z prawej na telefonie i menu rozwijane na komputerze. Mapa i wyszukiwanie są oddzielone od polityki prywatności oraz ustawień cookies.

Logowanie i wylogowanie są dostępne w sekcji konta u góry menu. Na komputerze nazwa użytkownika jest także widoczna obok hamburgera. Edycja danych miejsca i lokalizacji odbywa się w kreatorze.

## Dokumentacja

- [Opis techniczny i uruchomienie](TECHNICAL.md).
- [Zasady kodu i code review](CONTRIBUTING.md).
- [Obowiązujące zasady bezpieczeństwa](SECURITY.md).
- [Materiały referencyjne i plany](agent-context/reference/README.md).
- [Źródła wiedzy o historii Rybnika](resources/README.md).
- [Instrukcje agenta](AGENTS.md) i [materiały pomocnicze](agent-context/README.md).

Opis funkcji aktualizujemy w tej samej zmianie, która zmienia zachowanie aplikacji.

Każdy może zalogować się przez Google. Kreator jest dostępny tylko dla administratorów; rolami zarządza operator.

Baza dev zawiera m.in. Bazylikę św. Antoniego Padewskiego, Kamienicę Noaha Leschczinera, Rybnicką Synagogę, Państwowe Gimnazjum Męskie w Rybniku, Stary cmentarz żydowski oraz cztery przedwojenne stacje benzynowe: Plintów (Standard Oil), Ożoga, E. Dardy i przy warsztacie Krajewskiego. Pozostałe miejsca są przygotowywane do ponownego wprowadzenia.

Przy oddaleniu mapy pobliskie miejsca łączą się w grupy z liczbą punktów. Kliknięcie grupy przybliża mapę, a zmiana grupowania jest animowana; wybrane miejsce pozostaje widoczne osobno.

Panel „Miejsca” wyszukuje fragment nazwy i pozwala łączyć jeden tag z filtrem „Bez lokalizacji”. Wybór tagu pokazuje także miejsca, dla których jest on tagiem dodatkowym. Filtry dotyczą tylko listy miejsc; mapa nadal pokazuje wszystkie miejsca z lokalizacją i wyróżnia wybrane miejsce. Wyniki listy pokazują tagi oraz dostępny adres historyczny.

Materiały są podłączane do kart na dev wraz z dostępnym źródłem i informacją o prawach. Osoba przekazująca materiał odpowiada za prawo do jego udostępnienia.

Prywatny warsztat badań i jego skill pozostają zachowane, ale ich integracja z nowym modelem aplikacji wymaga osobnego dostosowania. Dotychczasowe narzędzia warsztatu mogą nie działać z nowym kontraktem.

Miejsce ma krótki opis, ręcznie wpisany udokumentowany zakres, wzmianki i galerię materiałów.

Karty miejsc są renderowane z aktualnych danych z bazy; mapa i wyszukiwarka pobierają listę przez publiczne API przy załadowaniu aplikacji. Otwarte strony nie odświeżają się automatycznie. Baza jest jedynym źródłem danych aplikacji; fikcyjne rekordy pozostają wyłącznie w testach i CI.

Znaczniki mapy pokazują ikonę pierwszego (głównego) tagu miejsca. Zielony oznacza dokładną lokalizację (wskazany budynek), bursztynowy z przerywanym obrysem — przybliżoną. „Mapa i legenda” ma zakładki „Warstwy” i „Legenda” z ustawieniami planu oraz objaśnieniami ikon, kolorów i grup. Na telefonie są osobne przyciski: mapa rozwija mały panel planu, pozwalając obserwować zmianę krycia, a legenda otwiera osobny modal ze stale widocznym zamknięciem i przewijaną treścią. Na komputerze zakładki są w panelu, domyślnie otwartym; jego zwinięcie można zapamiętać po zgodzie na preferencje.
