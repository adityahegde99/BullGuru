@echo off
echo ========================================
echo Training BullGuru Model
echo ========================================
echo.

echo Activating baseball-site conda environment...
call conda activate baseball-site

echo.
echo Training HistGradientBoosting model...
echo.

python train_model.py

echo.
echo ========================================
echo Model training complete!
echo Artifact: public\model_data.json
echo ========================================
echo.
pause
