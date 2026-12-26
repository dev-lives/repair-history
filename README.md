# 수리이력 앱

컴닥터 업무폰 화면을 찍거나 캡처해서 오더 이력을 저장하고, 전화번호 뒤 4자리나 접수번호로 지난 이력을 찾는 개인 업무용 웹앱(PWA)입니다.

## 쓰는 방법
- 폰 크롬에서 `https://dev-lives.github.io/repair-history/`를 열고, 메뉴(⋮)에서 **앱 설치**를 누릅니다.
- **📷 촬영**이나 **🖼 캡처 불러오기**로 업무폰 화면을 넣습니다.
- 검색창에 4자리를 넣으면 전화번호 뒤 4자리로, 6자리를 넣으면 접수번호로 찾습니다.

## 읽는 화면
| 화면 | 가져오는 값 |
|---|---|
| 접수 화면 (오더 정보) | 접수번호, 주소, 전화 뒤 4자리, 증상 |
| 완료 입력 (Step 1) | 조치내용 → 처리결과 |
| 결제 (Step 3) | 최종 결제 금액 → 처리금액 |
| 지난정산 / 처리실적 표 | 접번, 방문일, 매출+부가, 자재금액, 결제방법 (여러 건 일괄 반영) |

기사 실적 정보(목표금액, 순위, 기사수입금, 합산결과)는 저장하지 않습니다.

## 인식 방식
- **무료 OCR**: 폰 안에서 Tesseract.js(한국어)와 PaddleOCR 한국어 모델 두 엔진으로 읽어 서로 맞춰 봅니다. 키나 비용이 필요 없습니다. 엔진은 `vendor/tesseract/`, `vendor/paddle/`에 들어 있고, 처음 한 번 받아 폰에 저장합니다(PaddleOCR 쪽 약 12MB). 새 엔진을 못 받으면 Tesseract만으로 읽습니다.
- **Claude API**: 설정에 API 키를 넣으면 사용합니다. 더 정확하지만 유료입니다.

## 데이터
- 기록은 **각자 폰의 브라우저 저장소(IndexedDB)**에만 저장됩니다. 서버로 보내지 않습니다.
- 원본 사진은 저장하지 않습니다.
- 백업(JSON 파일)은 설정 → 백업 / 복원에서 월 내역 엑셀과 같은 방법(바로 발송, Gmail, 공유창, 파일만 저장)으로 보내고, 같은 화면에서 복원합니다.
- ⚠️ 백업 JSON 파일에는 고객 주소가 들어 있으니 **이 저장소에 올리지 마세요.**

## 인터넷 필수 / 업데이트
- 앱 화면 파일은 폰에 저장하지 않고 **열 때마다 최신 버전**을 받습니다. 그래서 파일을 올리면 다음에 열 때 바로 반영됩니다.
- 인터넷이 없으면 "인터넷 연결이 필요해요" 화면만 나오고, 사용 중에 끊기면 화면이 잠깁니다.
- 예외: OCR 엔진(`vendor/`)은 한 번 받은 뒤 폰에 저장합니다. 엔진을 바꿀 때는 폴더 이름을 바꾸거나 `sw.js`의 `OCR_CACHE`를 올립니다.
- 고칠 때마다 `app.js`의 `APP_VERSION`을 올리면 설정 화면 맨 아래에서 폰의 버전을 확인할 수 있습니다.

## 라이선스
- `vendor/tesseract/`: Tesseract.js, Apache-2.0 (`vendor/tesseract/LICENSE-tesseract.js.md`)
- `vendor/paddle/korean_rec.onnx.gz`, `chars.txt`: PaddleOCR korean_PP-OCRv5_mobile_rec를 ONNX로 바꾼 것, Apache-2.0 (`vendor/paddle/LICENSE-paddleocr.txt`)
- `vendor/paddle/ort*`: ONNX Runtime Web 1.31.1, MIT (`vendor/paddle/LICENSE-onnxruntime.txt`)
